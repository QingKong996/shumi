import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

export type PiJsonRecord = Record<string, unknown>

export type PiRpcTransport = {
  readonly pid: number | null
  send(record: PiJsonRecord): void
  onRecord(listener: (record: PiJsonRecord) => void): () => void
  onClose(listener: (error: Error) => void): () => void
  close(error?: Error): Promise<void>
}

export type PiProcessSpec = {
  executable: string
  args?: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
}

type StreamTransportOptions = {
  stdin: Writable
  stdout: Readable
  stderr?: Readable
  pid?: number | null
  maxLineBytes?: number
  observeStdoutClose?: boolean
  close?: () => void | Promise<void>
}

const DEFAULT_MAX_LINE_BYTES = 32 * 1024 * 1024
const STDERR_TAIL_BYTES = 8 * 1024

export function createPiStreamTransport(options: StreamTransportOptions): PiRpcTransport {
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES
  const recordListeners = new Set<(record: PiJsonRecord) => void>()
  const closeListeners = new Set<(error: Error) => void>()
  const decoder = new StringDecoder('utf8')
  let buffer = ''
  let stderrTail = ''
  let closed = false
  let closeTask: Promise<void> | null = null

  const close = (error?: Error): Promise<void> => {
    const failure = error ?? new Error('Pi RPC transport closed')

    if (!closed) {
      closed = true
      buffer = ''
      for (const listener of [...closeListeners]) {
        listener(failure)
      }
    }

    closeTask ??= Promise.resolve(options.close?.()).then(() => undefined)
    return closeTask
  }

  const processLine = (rawLine: string): void => {
    if (closed) return
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (line.trim().length === 0) return

    if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
      void close(new Error(`Pi RPC record exceeded ${maxLineBytes} bytes`))
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      void close(new Error('Pi RPC received invalid JSON'))
      return
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      void close(new Error('Pi RPC received a non-object record'))
      return
    }

    for (const listener of [...recordListeners]) {
      listener(parsed as PiJsonRecord)
    }
  }

  const feedChunk = (text: string): void => {
    if (closed) return
    buffer += text
    let newlineIndex = buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex)
      buffer = buffer.slice(newlineIndex + 1)
      processLine(line)
      if (closed) return
      newlineIndex = buffer.indexOf('\n')
    }
    if (Buffer.byteLength(buffer, 'utf8') > maxLineBytes) {
      void close(new Error(`Pi RPC record exceeded ${maxLineBytes} bytes`))
    }
  }

  options.stdout.on('data', (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    feedChunk(text)
  })

  options.stdout.on('end', () => {
    if (closed) return
    const tail = decoder.end()
    if (tail) {
      feedChunk(tail)
    }
    if (!closed && buffer.trim().length > 0) {
      const remaining = buffer
      buffer = ''
      processLine(remaining)
    }
  })

  options.stdout.on('error', (error) => void close(error))
  options.stdin.on('error', (error) => void close(error))
  options.stderr?.on('data', (chunk: Buffer | string) => {
    stderrTail = `${stderrTail}${chunk.toString()}`.slice(-STDERR_TAIL_BYTES)
  })

  if (options.observeStdoutClose !== false) {
    options.stdout.on('close', () => {
      const detail = stderrTail.trim()
      void close(new Error(detail ? `Pi RPC stream closed: ${detail}` : 'Pi RPC stream closed'))
    })
  }

  return {
    pid: options.pid ?? null,
    send(record) {
      if (closed) {
        throw new Error('Pi RPC transport is closed')
      }

      const line = JSON.stringify(record)
      if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
        throw new Error(`Pi RPC record exceeded ${maxLineBytes} bytes`)
      }

      options.stdin.write(`${line}\n`)
    },
    onRecord(listener) {
      recordListeners.add(listener)
      return () => recordListeners.delete(listener)
    },
    onClose(listener) {
      closeListeners.add(listener)
      return () => closeListeners.delete(listener)
    },
    close
  }
}

export function spawnPiRpcProcess(spec: PiProcessSpec): PiRpcTransport {
  const child = spawnPiProcess(spec)
  let stderrTail = ''
  child.stderr.on('data', (chunk: Buffer | string) => {
    stderrTail = `${stderrTail}${chunk.toString()}`.slice(-STDERR_TAIL_BYTES)
  })

  const transport = createPiStreamTransport({
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    pid: child.pid ?? null,
    observeStdoutClose: false,
    close: () => terminatePiChild(child)
  })

  child.on('error', (error) => void transport.close(error))
  child.on('close', (code, signal) => {
    const detail = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
    const extra = stderrTail.trim()
    void transport.close(
      new Error(
        extra ? `Pi process exited with ${detail}: ${extra}` : `Pi process exited with ${detail}`
      )
    )
  })

  return transport
}

export class PiRpcRequestError extends Error {
  constructor(
    readonly command: string,
    message: string
  ) {
    super(message)
    this.name = 'PiRpcRequestError'
  }
}

export class PiRpcTimeoutError extends Error {
  constructor(command: string, timeoutMs: number) {
    super(`Pi RPC command ${command} timed out after ${timeoutMs}ms`)
    this.name = 'PiRpcTimeoutError'
  }
}

type PendingCommand = {
  command: string
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout> | null
}

export class PiRpcRequester {
  private sequence = 0
  private readonly pending = new Map<string, PendingCommand>()

  constructor(
    private readonly transport: PiRpcTransport,
    private readonly defaultTimeoutMs = 30_000
  ) {
    transport.onRecord((record) => this.handleRecord(record))
    transport.onClose((error) => this.rejectAll(error))
  }

  request(
    command: string,
    params?: Record<string, unknown>,
    options: { timeoutMs?: number | null } = {}
  ): Promise<unknown> {
    const id = `pi-req-${++this.sequence}`
    const timeoutMs = options.timeoutMs === undefined ? this.defaultTimeoutMs : options.timeoutMs

    return new Promise<unknown>((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              this.pending.delete(id)
              reject(new PiRpcTimeoutError(command, timeoutMs))
            }, timeoutMs)

      timer?.unref()
      this.pending.set(id, { command, resolve, reject, timer })

      try {
        this.transport.send({
          ...(params ?? {}),
          id,
          type: command
        })
      } catch (error) {
        this.pending.delete(id)
        if (timer) clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private handleRecord(record: PiJsonRecord): void {
    if (record.type !== 'response') return
    if (typeof record.id !== 'string' && typeof record.id !== 'number') return

    const id = String(record.id)
    const pending = this.pending.get(id)
    if (!pending) return

    const responseCommand = typeof record.command === 'string' ? record.command : pending.command
    if (responseCommand !== pending.command) return

    this.pending.delete(id)
    if (pending.timer) clearTimeout(pending.timer)

    if (record.success === true) {
      pending.resolve(record.data)
      return
    }

    const message =
      typeof record.error === 'string' && record.error.trim().length > 0
        ? record.error
        : `Pi RPC command ${responseCommand} failed`
    pending.reject(new PiRpcRequestError(responseCommand, message))
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}

export function quoteWindowsCmdArg(value: string): string {
  return /[\s"&|<>^]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value
}

function spawnPiProcess(spec: PiProcessSpec): ChildProcessWithoutNullStreams {
  const args = spec.args ?? []
  const options = {
    cwd: spec.cwd,
    env: spec.env,
    stdio: 'pipe' as const,
    windowsHide: true
  }

  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(spec.executable)) {
    const command = [spec.executable, ...args].map(quoteWindowsCmdArg).join(' ')
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
      ...options,
      windowsVerbatimArguments: true
    })
  }

  return spawn(spec.executable, args, options)
}

function terminatePiChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(graceTimer)
      clearTimeout(killTimer)
      resolve()
    }

    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // Process already exited
      }
      finish()
    }, 3_500)

    const graceTimer = setTimeout(() => {
      if (settled) return
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
          windowsHide: true
        })
        killer.on('error', () => {
          try {
            child.kill()
          } catch {
            finish()
          }
        })
        return
      }

      try {
        child.kill('SIGTERM')
      } catch {
        finish()
      }
    }, 1_500)

    child.once('close', finish)
    graceTimer.unref()
    killTimer.unref()

    try {
      child.stdin.end()
    } catch {
      // Stdin already closed
    }
  })
}
