import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'

import {
  createStreamJsonlRpcTransport,
  JsonlRpcRequester,
  JsonlRpcRequestError,
  JsonlRpcTimeoutError,
  type JsonlRpcCodec
} from '../../src/adapters/codex/jsonl-rpc'

const simpleCodec: JsonlRpcCodec = {
  encodeRequest: (id, method, params) => ({ id, method, ...(params ? { params } : {}) }),
  decodeReply: (record) => {
    if (typeof record.id !== 'string' && typeof record.id !== 'number') return null
    if (typeof record.error === 'object' && record.error !== null) {
      const err = record.error as { code?: number; message?: string }
      return {
        id: record.id,
        error: { code: err.code ?? -1, message: err.message ?? 'err' }
      }
    }
    return 'result' in record
      ? { id: record.id, method: record.method as string | undefined, result: record.result }
      : null
  }
}

function createPipeTransport(maxLineBytes?: number) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const written: string[] = []
  stdin.on('data', (chunk) => written.push(chunk.toString('utf8')))

  const closedErrors: Error[] = []
  const transport = createStreamJsonlRpcTransport({
    stdin,
    stdout,
    stderr,
    pid: 42,
    maxLineBytes
  })
  transport.onClose((err) => closedErrors.push(err))

  return { stdin, stdout, stderr, written, closedErrors, transport }
}

describe('JSONL-RPC transport and requester', () => {
  it('sends requests and resolves matching replies', async () => {
    const { stdout, written, transport } = createPipeTransport()
    const requester = new JsonlRpcRequester(transport, simpleCodec, 5_000)

    expect(transport.pid).toBe(42)

    const reqPromise = requester.request('ping', { value: 1 })
    const sent = JSON.parse(written[0].trim())
    expect(sent).toEqual({ id: '1', method: 'ping', params: { value: 1 } })

    // Non-matching reply method is ignored
    stdout.write(`${JSON.stringify({ id: '1', method: 'other', result: 'wrong' })}\n`)
    // Empty line is ignored
    stdout.write('\n')
    // Matching reply resolves
    stdout.write(`${JSON.stringify({ id: '1', result: { ok: true } })}\n`)

    await expect(reqPromise).resolves.toEqual({ ok: true })
    await transport.close()
  })

  it('rejects with JsonlRpcRequestError on RPC error reply', async () => {
    const { stdout, transport } = createPipeTransport()
    const requester = new JsonlRpcRequester(transport, simpleCodec, 5_000)

    const reqPromise = requester.request('fail')
    stdout.write(`${JSON.stringify({ id: '1', error: { code: -32600, message: 'bad' } })}\n`)

    await expect(reqPromise).rejects.toBeInstanceOf(JsonlRpcRequestError)
    await expect(reqPromise).rejects.toMatchObject({ code: -32600, message: 'bad' })
    await transport.close()
  })

  it('rejects with JsonlRpcTimeoutError when no reply arrives in time', async () => {
    vi.useFakeTimers()
    try {
      const { transport } = createPipeTransport()
      const requester = new JsonlRpcRequester(transport, simpleCodec, 100)

      const reqPromise = requester.request('slow')
      vi.advanceTimersByTime(150)

      await expect(reqPromise).rejects.toBeInstanceOf(JsonlRpcTimeoutError)
      await transport.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('closes transport and rejects pending calls on invalid JSON, non-object JSON, or oversized lines', async () => {
    const caseInvalid = createPipeTransport()
    const req1 = new JsonlRpcRequester(caseInvalid.transport, simpleCodec).request('a')
    caseInvalid.stdout.write('{not json}\n')
    await expect(req1).rejects.toThrow('invalid JSON')
    expect(() => caseInvalid.transport.send({ a: 1 })).toThrow('closed')

    const caseArray = createPipeTransport()
    const req2 = new JsonlRpcRequester(caseArray.transport, simpleCodec).request('a')
    caseArray.stdout.write('[1,2,3]\n')
    await expect(req2).rejects.toThrow('non-object')

    const caseBig = createPipeTransport(16)
    expect(() => caseBig.transport.send({ long: '01234567890123456789' })).toThrow('exceeded')
    const req3 = new JsonlRpcRequester(caseBig.transport, simpleCodec).request('a')
    caseBig.stdout.write(`${JSON.stringify({ data: '01234567890123456789' })}\n`)
    await expect(req3).rejects.toThrow('exceeded')
  })

  it('captures stderr tail when stdout closes unexpectedly', async () => {
    const { stdout, stderr, transport } = createPipeTransport()
    const requester = new JsonlRpcRequester(transport, simpleCodec)
    const req = requester.request('a')

    stderr.write('boom details')
    stdout.end()

    await expect(req).rejects.toThrow('boom details')
  })
})
