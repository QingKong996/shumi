import type {
  ChatEntry,
  ChatMessageEntry,
  ChatNoticeEntry,
  ChatToolEntry,
  WorkerChatStatus
} from '@/hooks/use-agent-chat'

export type NonTextChatItem =
  | {
      kind: 'reasoning'
      key: string
      entry: ChatMessageEntry
    }
  | {
      kind: 'tool'
      key: string
      entry: ChatToolEntry
    }

export type ChatRenderBlock =
  | {
      kind: 'message'
      key: string
      entry: ChatMessageEntry
    }
  | {
      kind: 'notice'
      key: string
      entry: ChatNoticeEntry
    }
  | {
      kind: 'tool'
      key: string
      entry: ChatToolEntry
    }
  | {
      kind: 'non-text-group'
      key: string
      items: NonTextChatItem[]
      active: boolean
    }

export function buildChatRenderBlocks(
  entries: ChatEntry[],
  status: WorkerChatStatus
): ChatRenderBlock[] {
  const blocks: ChatRenderBlock[] = []
  let buffer: NonTextChatItem[] = []
  let trailingStreamingMessage: ChatMessageEntry | null = null
  const isTurnRunning = status === 'running'

  const flushBuffer = (followedByContent: boolean): void => {
    if (buffer.length === 0) {
      return
    }

    if (buffer.length === 1) {
      const only = buffer[0]

      if (only.kind === 'tool') {
        blocks.push({ kind: 'tool', key: only.key, entry: only.entry })
      } else {
        blocks.push({ kind: 'message', key: `message:${only.entry.id}`, entry: only.entry })
      }

      buffer = []
      return
    }

    const items = buffer
    const hasStreamingOrRunning = items.some((item) =>
      item.kind === 'tool' ? item.entry.status === 'running' : item.entry.streaming
    )

    blocks.push({
      kind: 'non-text-group',
      key: `non-text-group:${items[0].key}`,
      items,
      active: !followedByContent && (isTurnRunning || hasStreamingOrRunning)
    })
    buffer = []
  }

  for (const entry of entries) {
    if (entry.kind === 'tool') {
      trailingStreamingMessage = null
      buffer.push({ kind: 'tool', key: `tool:${entry.id}`, entry })
      continue
    }

    if (entry.kind === 'notice') {
      trailingStreamingMessage = null
      flushBuffer(true)
      blocks.push({ kind: 'notice', key: `notice:${entry.id}`, entry })
      continue
    }

    if (entry.role !== 'assistant') {
      trailingStreamingMessage = null
      flushBuffer(true)
      blocks.push({ kind: 'message', key: `message:${entry.id}`, entry })
      continue
    }

    const hasReasoning = entry.reasoning.trim().length > 0
    const hasText = entry.text.trim().length > 0

    if (!hasReasoning && !hasText) {
      if (entry.streaming) {
        trailingStreamingMessage = entry
      }
      continue
    }

    trailingStreamingMessage = null

    if (hasReasoning && !hasText) {
      buffer.push({ kind: 'reasoning', key: `reasoning:${entry.id}`, entry })
      continue
    }

    if (hasReasoning && hasText) {
      if (buffer.length > 0) {
        buffer.push({
          kind: 'reasoning',
          key: `reasoning:${entry.id}`,
          entry: { ...entry, text: '', streaming: false }
        })
        flushBuffer(true)
        blocks.push({
          kind: 'message',
          key: `message:${entry.id}`,
          entry: { ...entry, reasoning: '' }
        })
      } else {
        blocks.push({ kind: 'message', key: `message:${entry.id}`, entry })
      }
      continue
    }

    flushBuffer(true)
    blocks.push({ kind: 'message', key: `message:${entry.id}`, entry })
  }

  flushBuffer(false)

  if (trailingStreamingMessage) {
    blocks.push({
      kind: 'message',
      key: `message:${trailingStreamingMessage.id}`,
      entry: trailingStreamingMessage
    })
  }

  return blocks
}
