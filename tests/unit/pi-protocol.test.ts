import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'

import {
  buildPiModelOptions,
  buildPiSettingFields,
  extractPiContentText,
  extractPiMessageParts,
  extractPiStatsUsage,
  extractPiUsage,
  formatPiModelId,
  parsePiModelId
} from '../../src/adapters/pi/protocol-helpers'
import {
  createPiStreamTransport,
  PiRpcRequester,
  PiRpcRequestError,
  PiRpcTimeoutError,
  quoteWindowsCmdArg,
  type PiJsonRecord
} from '../../src/adapters/pi/rpc-transport'

describe('Pi RPC transport and protocol helpers', () => {
  it('flushes trailing record on EOF and closes transport on malformed, non-object, or oversized frames', async () => {
    const flushIn = new PassThrough()
    const flushOut = new PassThrough()
    const flushTransport = createPiStreamTransport({ stdin: flushIn, stdout: flushOut })
    const flushed: PiJsonRecord[] = []
    flushTransport.onRecord((r) => flushed.push(r))
    flushOut.end('{"type":"agent_settled","aborted":false}')
    await new Promise((r) => setTimeout(r, 10))
    expect(flushed).toEqual([{ type: 'agent_settled', aborted: false }])
    await flushTransport.close()

    const captureCloseError = async (
      setup: (stdout: PassThrough, stderr: PassThrough) => void,
      maxLineBytes?: number
    ): Promise<string> => {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      const transport = createPiStreamTransport({ stdin, stdout, stderr, maxLineBytes })
      let closedError = ''
      transport.onClose((err) => {
        closedError = err.message
      })
      setup(stdout, stderr)
      await new Promise((r) => setTimeout(r, 10))
      await transport.close()
      return closedError
    }

    expect(await captureCloseError((out) => void out.write('{bad json\n'))).toContain(
      'invalid JSON'
    )
    expect(await captureCloseError((out) => void out.write('[1,2,3]\n'))).toContain(
      'non-object record'
    )
    expect(
      await captureCloseError(
        (out) => void out.write(`${JSON.stringify({ a: 'x'.repeat(80) })}\n`),
        32
      )
    ).toContain('exceeded 32 bytes')
    expect(
      await captureCloseError((out, err) => {
        err.write('fatal pi crash')
        out.end()
      })
    ).toContain('fatal pi crash')

    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const capped = createPiStreamTransport({ stdin, stdout, maxLineBytes: 24 })
    expect(() => capped.send({ payload: 'x'.repeat(50) })).toThrow('exceeded 24 bytes')
    await capped.close()
    expect(() => capped.send({ type: 'get_state' })).toThrow('transport is closed')
  })

  it('correlates Pi RPC commands, ignores mismatched commands, rejects errors/close, and enforces timeouts', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const transport = createPiStreamTransport({ stdin, stdout })
    const requester = new PiRpcRequester(transport, 50)

    const written: PiJsonRecord[] = []
    stdin.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        written.push(JSON.parse(line) as PiJsonRecord)
      }
    })

    const okPromise = requester.request('get_state')
    await new Promise((r) => setTimeout(r, 0))
    const req1 = written[0]
    stdout.write(
      `${JSON.stringify({ id: req1.id, type: 'response', command: 'wrong_cmd', success: true, data: {} })}\n`
    )
    stdout.write(
      `${JSON.stringify({ id: req1.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 's1' } })}\n`
    )
    await expect(okPromise).resolves.toEqual({ sessionId: 's1' })

    const errPromise = requester.request('set_model', { provider: 'bad', modelId: 'x' })
    await new Promise((r) => setTimeout(r, 0))
    const req2 = written[1]
    stdout.write(
      `${JSON.stringify({ id: req2.id, type: 'response', command: 'set_model', success: false, error: 'Model not found' })}\n`
    )
    await expect(errPromise).rejects.toThrow(PiRpcRequestError)

    const fallbackErrPromise = requester.request('abort')
    await new Promise((r) => setTimeout(r, 0))
    const req3 = written[2]
    stdout.write(
      `${JSON.stringify({ id: req3.id, type: 'response', command: 'abort', success: false })}\n`
    )
    await expect(fallbackErrPromise).rejects.toThrow('Pi RPC command abort failed')

    await expect(
      requester.request('get_available_models', undefined, { timeoutMs: 15 })
    ).rejects.toThrow(PiRpcTimeoutError)

    const closedPending = requester.request('get_state', undefined, { timeoutMs: 5_000 })
    await transport.close(new Error('dropped'))
    await expect(closedPending).rejects.toThrow('dropped')
  })

  it('deduplicates models, disambiguates duplicate names, and handles edge-case ids, content, usage, and quoting', () => {
    expect(formatPiModelId(null, 'solo')).toBe('solo')
    expect(formatPiModelId('deepseek', null)).toBeNull()
    expect(parsePiModelId('/leading')).toBeNull()
    expect(parsePiModelId('trailing/')).toBeNull()
    expect(parsePiModelId(null)).toBeNull()

    expect(buildPiModelOptions(null, null, null)).toEqual([])
    const models = buildPiModelOptions(
      [
        {
          provider: 'deepseek',
          id: 'deepseek-v4-pro',
          name: 'Shared Name',
          reasoning: true,
          thinkingLevelMap: { minimal: null, low: null, medium: null, high: 'high', max: 'max' }
        },
        {
          provider: 'deepseek',
          id: 'deepseek-v4-pro',
          name: 'Duplicate',
          reasoning: true
        },
        {
          provider: 'anthropic',
          id: 'claude-haiku',
          name: 'Shared Name',
          reasoning: false
        }
      ],
      { provider: 'deepseek', id: 'deepseek-v4-pro' },
      'high',
      ['off', 'high', 'max']
    )

    expect(models).toEqual([
      {
        id: 'deepseek/deepseek-v4-pro',
        name: 'Shared Name (deepseek)',
        description: 'deepseek',
        reasoningEfforts: ['off', 'high', 'max'],
        defaultReasoningEffort: 'high',
        isDefault: true
      },
      {
        id: 'anthropic/claude-haiku',
        name: 'Shared Name (anthropic)',
        description: 'anthropic',
        reasoningEfforts: ['off'],
        defaultReasoningEffort: 'off',
        isDefault: false
      }
    ])

    expect(buildPiSettingFields('unknown')[0]?.currentValue).toBeNull()
    expect(extractPiContentText([{ type: 'text', text: 'hi' }, { type: 'image' }])).toBe(
      'hi\n[image]'
    )
    expect(extractPiContentText(42)).toBe('')
    expect(extractPiMessageParts('solo')).toEqual([{ type: 'text', text: 'solo' }])
    expect(extractPiMessageParts('')).toEqual([])

    expect(extractPiUsage(null)).toBeNull()
    expect(extractPiUsage({})).toBeNull()
    expect(extractPiStatsUsage(null)).toBeNull()
    expect(extractPiStatsUsage({})).toBeNull()
    expect(
      extractPiUsage(
        { input: 1000, output: 200, cacheRead: 500, cacheWrite: 50, totalTokens: 1750 },
        128000
      )
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 200,
      totalTokens: 1750,
      contextTokens: 1750,
      contextWindow: 128000
    })
    expect(
      extractPiStatsUsage({
        tokens: { input: 5000, output: 1000, total: 6000 },
        contextUsage: { tokens: 12000, contextWindow: 200000 }
      })
    ).toEqual({
      inputTokens: 5000,
      outputTokens: 1000,
      totalTokens: 6000,
      contextTokens: 12000,
      contextWindow: 200000
    })

    expect(quoteWindowsCmdArg('C:\\Users\\Alice Smith\\pi.cmd')).toBe(
      '"C:\\Users\\Alice Smith\\pi.cmd"'
    )
    expect(quoteWindowsCmdArg('--mode')).toBe('--mode')
  })
})
