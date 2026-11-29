import { describe, expect, it } from 'vitest'

import type { ShumiEventPayload } from '../../../shared/agent/events'
import { PiHarnessAdapter } from '../adapters/pi'
import { FakeJsonlRpcTransport } from './fake-transport'

function createPiAdapter(): {
  adapter: PiHarnessAdapter
  events: ShumiEventPayload[]
  transport: FakeJsonlRpcTransport
} {
  const transport = new FakeJsonlRpcTransport()
  const events: ShumiEventPayload[] = []
  const adapter = new PiHarnessAdapter(transport, {
    emit: (event) => events.push(event)
  })

  transport.onSend = (record) => {
    if (record.type === 'get_state') {
      queueMicrotask(() => {
        transport.emit({
          type: 'response',
          id: record.id,
          command: 'get_state',
          success: true,
          data: {
            model: { provider: 'anthropic', id: 'claude-sonnet' },
            thinkingLevel: 'high',
            isStreaming: false,
            sessionId: 'session-1'
          }
        })
      })
    } else if (record.type === 'get_messages') {
      queueMicrotask(() => {
        transport.emit({
          type: 'response',
          id: record.id,
          command: 'get_messages',
          success: true,
          data: {
            messages: [
              {
                role: 'user',
                content: [{ type: 'text', text: 'hello' }],
                timestamp: 1_700_000_000_000
              },
              {
                role: 'assistant',
                content: [
                  { type: 'text', text: 'hi' },
                  {
                    type: 'toolCall',
                    id: 'call-1',
                    name: 'read',
                    arguments: { path: 'README.md' }
                  }
                ],
                timestamp: 1_700_000_001_000
              },
              {
                role: 'toolResult',
                toolCallId: 'call-1',
                toolName: 'read',
                content: [{ type: 'text', text: 'contents' }],
                isError: false
              }
            ]
          }
        })
      })
    }
  }

  return { adapter, events, transport }
}

describe('PiHarnessAdapter', () => {
  it('resumes a session and restores its history', async () => {
    const { adapter, transport } = createPiAdapter()

    const result = await adapter.start({
      cwd: 'C:\\repo',
      resumeId: 'session-1'
    })

    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        type: 'get_messages'
      })
    )
    expect(result).toMatchObject({
      nativeSessionId: 'session-1',
      status: 'idle'
    })
    expect(result.history).toEqual([
      {
        type: 'message',
        id: 'pi-history-message-0',
        role: 'user',
        content: [{ type: 'text', text: 'hello' }],
        timestamp: 1_700_000_000_000
      },
      {
        type: 'message',
        id: 'pi-history-message-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        timestamp: 1_700_000_001_000
      },
      {
        type: 'tool',
        id: 'call-1',
        name: 'read',
        input: { path: 'README.md' },
        output: 'contents',
        status: 'completed',
        timestamp: 1_700_000_001_000
      }
    ])
  })

  it('rejects resume and closes transport when get_messages fails', async () => {
    const { adapter, transport } = createPiAdapter()
    const baseOnSend = transport.onSend
    let closed = false

    transport.onClose(() => {
      closed = true
    })

    transport.onSend = (record) => {
      if (record.type === 'get_messages') {
        queueMicrotask(() => {
          transport.emit({
            type: 'response',
            id: record.id,
            command: 'get_messages',
            success: false,
            error: 'Failed to read session file'
          })
        })
        return
      }

      baseOnSend?.(record)
    }

    await expect(
      adapter.start({
        cwd: 'C:\\repo',
        resumeId: 'session-1'
      })
    ).rejects.toThrow('Failed to read session file')
    expect(closed).toBe(true)
  })

  it('maps the Pi lifecycle and chooses the correct streaming behavior', async () => {
    const { adapter, events, transport } = createPiAdapter()

    await adapter.start({ cwd: 'C:\\repo' })

    expect(events[0]).toMatchObject({
      type: 'session.started',
      harness: 'pi',
      model: 'anthropic/claude-sonnet',
      effort: 'high'
    })

    await adapter.send({ text: 'first' })
    expect(transport.sent.at(-1)).toMatchObject({
      type: 'prompt',
      message: 'first',
      streamingBehavior: 'followUp'
    })

    transport.emit({ type: 'agent_start' })
    await adapter.send({ text: 'second' })
    expect(transport.sent.at(-1)).toMatchObject({
      type: 'prompt',
      message: 'second',
      streamingBehavior: 'steer'
    })

    transport.emit({
      type: 'message_start',
      message: { role: 'assistant', content: [] }
    })
    transport.emit({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'Hello' }
    })
    transport.emit({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }]
      }
    })
    transport.emit({ type: 'agent_settled', aborted: false })

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'turn.started', turnId: 'pi-turn-1' }),
        expect.objectContaining({
          type: 'message.delta',
          channel: 'text',
          delta: 'Hello'
        }),
        expect.objectContaining({
          type: 'message.completed',
          content: [{ type: 'text', text: 'Hello' }]
        }),
        expect.objectContaining({
          type: 'turn.completed',
          turnId: 'pi-turn-1',
          status: 'completed'
        })
      ])
    )
  })

  it('maps extension dialogs to questions and sends Pi the selected value', async () => {
    const { adapter, events, transport } = createPiAdapter()

    await adapter.start({ cwd: 'C:\\repo' })
    transport.emit({
      type: 'extension_ui_request',
      id: 'dialog-1',
      method: 'select',
      title: 'Choose an option',
      options: ['alpha', 'beta']
    })

    expect(events.at(-1)).toMatchObject({
      type: 'request.opened',
      requestId: 'dialog-1',
      kind: 'question',
      questions: [
        {
          id: 'select',
          options: [
            { id: 'option-0', label: 'alpha' },
            { id: 'option-1', label: 'beta' }
          ]
        }
      ]
    })

    await adapter.respond('dialog-1', {
      answers: [{ questionId: 'select', optionId: 'option-1' }]
    })

    expect(transport.sent.at(-1)).toEqual({
      type: 'extension_ui_response',
      id: 'dialog-1',
      value: 'beta'
    })
    expect(events.at(-1)).toMatchObject({
      type: 'request.closed',
      requestId: 'dialog-1',
      outcome: 'answered'
    })
  })
})
