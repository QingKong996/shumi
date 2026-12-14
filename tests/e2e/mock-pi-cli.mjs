import { readFileSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

const args = process.argv.slice(2)
if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write('1.6.1-e2e\n')
  process.exit(0)
}

const sessionFlagIdx = args.indexOf('--session')
const sessionFile = sessionFlagIdx >= 0 ? (args[sessionFlagIdx + 1] ?? null) : null

const MODELS = [
  {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    provider: 'deepseek',
    reasoning: true,
    contextWindow: 1_000_000,
    thinkingLevelMap: { minimal: null, low: null, medium: null, high: 'high', max: 'max' }
  },
  {
    id: 'deepseek-flash',
    name: 'DeepSeek V4.1 Flash',
    provider: 'deepseek',
    reasoning: true,
    contextWindow: 1_000_000,
    thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', max: 'max' }
  }
]

let sessionId = 'pi-e2e-live-1'
let currentModel = MODELS[0]
let thinkingLevel = 'high'
let steeringMode = 'one-at-a-time'
let isStreaming = false
let slowTimer = null
let activeUiResolver = null
let slowBuffer = ''
const historyMessages = []

if (sessionFile) {
  try {
    const raw = readFileSync(sessionFile, 'utf8')
    for (const rawLine of raw.split('\n')) {
      const line = rawLine.replace(/\r$/, '').trim()
      if (!line) continue
      const entry = JSON.parse(line)
      if (entry.type === 'session' && typeof entry.id === 'string') {
        sessionId = entry.id
      } else if (entry.type === 'model_change') {
        const found = MODELS.find((m) => m.provider === entry.provider && m.id === entry.modelId)
        if (found) currentModel = found
      } else if (
        entry.type === 'thinking_level_change' &&
        typeof entry.thinkingLevel === 'string'
      ) {
        thinkingLevel = entry.thinkingLevel
      } else if (entry.type === 'message' && entry.message) {
        historyMessages.push(entry.message)
      }
    }
  } catch {
    sessionId = sessionFile
  }
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function supportedLevels(model) {
  if (!model.reasoning) return ['off']
  const all = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  return all.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level]
    if (mapped === null) return false
    if (level === 'xhigh' || level === 'max') return mapped !== undefined
    return true
  })
}

function replyOk(id, command, data) {
  send({ id, type: 'response', command, success: true, ...(data !== undefined ? { data } : {}) })
}

function replyErr(id, command, error) {
  send({ id, type: 'response', command, success: false, error })
}

function finishSlow(aborted) {
  if (!isStreaming) return
  if (slowTimer) {
    clearTimeout(slowTimer)
    slowTimer = null
  }
  const text = `${slowBuffer}${aborted ? ' [pi-aborted]' : ' [pi-done]'}`
  send({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'text_delta',
      contentIndex: 1,
      delta: aborted ? ' [pi-aborted]' : ' [pi-done]'
    }
  })
  send({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '**Pi planning**\nStreaming live reasoning' },
        { type: 'text', text }
      ],
      stopReason: aborted ? 'aborted' : 'stop'
    }
  })
  isStreaming = false
  send({ type: 'agent_settled', aborted })
}

function handlePrompt(id, message, streamingBehavior) {
  if (isStreaming) {
    if (streamingBehavior === 'steer') {
      replyOk(id, 'prompt', { disposition: 'queued' })
      send({
        type: 'message_end',
        message: { role: 'user', content: message, timestamp: Date.now() }
      })
      slowBuffer += ` [pi-steered: ${message}]`
      send({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'text_delta',
          contentIndex: 1,
          delta: ` [pi-steered: ${message}]`
        }
      })
      return
    }
    replyErr(id, 'prompt', 'Agent is already streaming')
    return
  }

  isStreaming = true
  replyOk(id, 'prompt', { disposition: 'started' })
  send({ type: 'agent_start' })
  send({ type: 'message_end', message: { role: 'user', content: message, timestamp: Date.now() } })

  if (message.includes('pi-slow')) {
    slowBuffer = 'pi working...'
    send({ type: 'message_start', message: { role: 'assistant', content: [] } })
    send({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 }
    })
    send({
      type: 'message_update',
      assistantMessageEvent: {
        type: 'thinking_delta',
        contentIndex: 0,
        delta: '**Pi planning**\nStreaming live reasoning'
      }
    })
    send({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_end', contentIndex: 0 }
    })
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 1 } })
    send({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: slowBuffer }
    })
    slowTimer = setTimeout(() => finishSlow(false), 20_000)
    return
  }

  if (message.includes('pi-ui')) {
    send({
      type: 'extension_ui_request',
      id: 'pi-ui-confirm',
      method: 'confirm',
      title: 'Apply Pi extension change?',
      message: 'Confirm modifying config.ts'
    })
    activeUiResolver = (confirmRes) => {
      const confirmed = confirmRes.confirmed === true
      send({
        type: 'extension_ui_request',
        id: 'pi-ui-editor',
        method: 'editor',
        title: 'Edit Pi commit note',
        prefill: 'initial draft\nline 2'
      })
      activeUiResolver = (editorRes) => {
        activeUiResolver = null
        const note = editorRes.cancelled ? 'cancelled' : String(editorRes.value ?? '')
        const reply = `Pi UI done: confirmed=${confirmed} note=${note.replace(/\n/g, ' / ')}`
        send({ type: 'message_start', message: { role: 'assistant', content: [] } })
        send({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_start', contentIndex: 0 }
        })
        send({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: reply }
        })
        send({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: reply }],
            stopReason: 'stop'
          }
        })
        isStreaming = false
        send({ type: 'agent_settled', aborted: false })
      }
    }
    return
  }

  send({ type: 'message_start', message: { role: 'assistant', content: [] } })
  send({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 }
  })
  send({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'thinking_delta',
      contentIndex: 0,
      delta: '**Checking Pi workspace**\nApplying edit'
    }
  })
  send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', contentIndex: 0 } })
  send({
    type: 'tool_execution_start',
    toolCallId: 'pi-edit-1',
    toolName: 'edit',
    args: { path: 'src/pi-demo.ts', edits: [{ oldText: 'v1', newText: 'v2' }] }
  })
  send({
    type: 'tool_execution_end',
    toolCallId: 'pi-edit-1',
    toolName: 'edit',
    isError: false,
    durationMs: 35,
    result: {
      content: [{ type: 'text', text: 'Edited src/pi-demo.ts' }],
      details: {
        patch:
          '--- a/src/pi-demo.ts\n+++ b/src/pi-demo.ts\n@@ -1,1 +1,1 @@\n-export const v = 1\n+export const v = 2\n'
      }
    }
  })

  const reply = `Pi reply: ${message} | model=${currentModel.provider}/${currentModel.id} effort=${thinkingLevel} steering=${steeringMode}`
  send({
    type: 'message_update',
    usage: { input: 200, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 250 },
    assistantMessageEvent: { type: 'text_start', contentIndex: 1 }
  })
  send({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: reply }
  })
  send({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '**Checking Pi workspace**\nApplying edit' },
        { type: 'text', text: reply }
      ],
      usage: { input: 200, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 250 },
      stopReason: 'stop'
    }
  })
  isStreaming = false
  send({ type: 'agent_settled', aborted: false })
}

function handleRecord(record) {
  if (record.type === 'extension_ui_response') {
    if (activeUiResolver) {
      const fn = activeUiResolver
      fn(record)
    }
    return
  }

  const { id, type } = record
  switch (type) {
    case 'get_state':
      replyOk(id, 'get_state', {
        sessionId,
        model: currentModel,
        thinkingLevel,
        steeringMode,
        followUpMode: 'one-at-a-time',
        isStreaming,
        isCompacting: false,
        autoCompactionEnabled: true,
        messageCount: historyMessages.length,
        pendingMessageCount: 0
      })
      return
    case 'get_available_models':
      replyOk(id, 'get_available_models', { models: MODELS })
      return
    case 'get_available_thinking_levels':
      replyOk(id, 'get_available_thinking_levels', { levels: supportedLevels(currentModel) })
      return
    case 'get_messages':
      replyOk(id, 'get_messages', { messages: historyMessages })
      return
    case 'get_session_stats':
      replyOk(id, 'get_session_stats', {
        tokens: { input: 1000, output: 200, total: 1200 },
        contextUsage: { tokens: 1200, contextWindow: 1_000_000 }
      })
      return
    case 'set_model': {
      const next = MODELS.find((m) => m.provider === record.provider && m.id === record.modelId)
      if (!next) {
        replyErr(id, 'set_model', `Model not found: ${record.provider}/${record.modelId}`)
        return
      }
      currentModel = next
      const levels = supportedLevels(currentModel)
      if (!levels.includes(thinkingLevel)) {
        thinkingLevel = levels[0] ?? 'off'
      }
      replyOk(id, 'set_model', currentModel)
      return
    }
    case 'set_thinking_level':
      thinkingLevel = String(record.level)
      replyOk(id, 'set_thinking_level')
      return
    case 'set_steering_mode':
      steeringMode = String(record.mode)
      replyOk(id, 'set_steering_mode')
      return
    case 'prompt':
      handlePrompt(id, String(record.message ?? ''), record.streamingBehavior)
      return
    case 'clear_queue':
      replyOk(id, 'clear_queue', { steering: [], followUp: [] })
      return
    case 'abort':
      replyOk(id, 'abort')
      finishSlow(true)
      return
    default:
      replyErr(id, String(type), `Unsupported command: ${type}`)
  }
}

const decoder = new StringDecoder('utf8')
let buf = ''

process.stdin.on('data', (chunk) => {
  buf += decoder.write(chunk)
  let idx = buf.indexOf('\n')
  while (idx !== -1) {
    const line = buf.slice(0, idx).replace(/\r$/, '').trim()
    buf = buf.slice(idx + 1)
    if (line) {
      handleRecord(JSON.parse(line))
    }
    idx = buf.indexOf('\n')
  }
})

process.stdin.on('end', () => {
  if (slowTimer) clearTimeout(slowTimer)
  process.exit(0)
})
