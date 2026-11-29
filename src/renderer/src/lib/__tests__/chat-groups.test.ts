import { describe, expect, it } from 'vitest'

import type {
  ChatEntry,
  ChatMessageEntry,
  ChatNoticeEntry,
  ChatToolEntry
} from '@/hooks/use-agent-chat'
import { buildChatRenderBlocks } from '../chat-groups'

function message(
  id: string,
  overrides: Partial<Omit<ChatMessageEntry, 'kind' | 'id'>> = {}
): ChatMessageEntry {
  return {
    kind: 'message',
    id,
    role: 'assistant',
    text: '',
    reasoning: '',
    streaming: false,
    ...overrides
  }
}

function tool(
  id: string,
  overrides: Partial<Omit<ChatToolEntry, 'kind' | 'id'>> = {}
): ChatToolEntry {
  return {
    kind: 'tool',
    id,
    name: 'shell',
    input: null,
    output: '',
    status: 'completed',
    ...overrides
  }
}

function notice(id: string, text = 'notice'): ChatNoticeEntry {
  return {
    kind: 'notice',
    id,
    level: 'warning',
    text
  }
}

describe('buildChatRenderBlocks', () => {
  it('does not wrap single non-text items', () => {
    const entries: ChatEntry[] = [
      message('u1', { role: 'user', text: 'hello' }),
      tool('t1'),
      message('a1', { text: 'done' }),
      message('a2', { reasoning: 'thinking' }),
      message('u2', { role: 'user', text: 'next' }),
      message('a3', { reasoning: 'more thinking', text: 'answer' })
    ]

    const blocks = buildChatRenderBlocks(entries, 'idle')

    expect(blocks.map((block) => block.kind)).toEqual([
      'message',
      'tool',
      'message',
      'message',
      'message',
      'message'
    ])
  })

  it('groups consecutive reasoning and tool items when count exceeds 1', () => {
    const entries: ChatEntry[] = [
      message('u1', { role: 'user', text: 'inspect' }),
      message('r1', { reasoning: 'step 1' }),
      tool('t1'),
      tool('t2'),
      message('a1', { text: 'summary' })
    ]

    const blocks = buildChatRenderBlocks(entries, 'idle')

    expect(blocks.map((block) => block.kind)).toEqual(['message', 'non-text-group', 'message'])

    const group = blocks[1]

    if (group.kind !== 'non-text-group') {
      throw new Error('Expected non-text-group')
    }

    expect(group.key).toBe('non-text-group:reasoning:r1')
    expect(group.items.map((item) => item.key)).toEqual(['reasoning:r1', 'tool:t1', 'tool:t2'])
    expect(group.active).toBe(false)
  })

  it('splits reasoning from an assistant message with text to merge with preceding non-text items', () => {
    const entries: ChatEntry[] = [
      tool('t1'),
      message('a1', { reasoning: 'analyzing output', text: 'final answer' })
    ]

    const blocks = buildChatRenderBlocks(entries, 'running')

    expect(blocks.map((block) => block.kind)).toEqual(['non-text-group', 'message'])

    const group = blocks[0]
    const textBlock = blocks[1]

    if (group.kind !== 'non-text-group' || textBlock.kind !== 'message') {
      throw new Error('Unexpected block kinds')
    }

    expect(group.items.map((item) => item.key)).toEqual(['tool:t1', 'reasoning:a1'])
    expect(group.active).toBe(false)
    expect(textBlock.entry.reasoning).toBe('')
    expect(textBlock.entry.text).toBe('final answer')
  })

  it('keeps notices independent and splits surrounding non-text runs', () => {
    const entries: ChatEntry[] = [tool('t1'), tool('t2'), notice('n1'), tool('t3')]

    const blocks = buildChatRenderBlocks(entries, 'idle')

    expect(blocks.map((block) => block.kind)).toEqual(['non-text-group', 'notice', 'tool'])
  })

  it('keeps trailing group active while running and collapses once text appears or turn finishes', () => {
    const runningEntries: ChatEntry[] = [
      message('u1', { role: 'user', text: 'run' }),
      tool('t1'),
      message('empty-done'),
      tool('t2', { status: 'running' }),
      message('stream-pending', { streaming: true })
    ]

    const runningBlocks = buildChatRenderBlocks(runningEntries, 'running')
    expect(runningBlocks.map((block) => block.kind)).toEqual([
      'message',
      'non-text-group',
      'message'
    ])

    const activeGroup = runningBlocks[1]
    if (activeGroup.kind !== 'non-text-group') {
      throw new Error('Expected non-text-group')
    }
    expect(activeGroup.active).toBe(true)
    expect(activeGroup.items.map((item) => item.key)).toEqual(['tool:t1', 'tool:t2'])

    const completedTurnBlocks = buildChatRenderBlocks(
      [message('u1', { role: 'user', text: 'run' }), tool('t1'), tool('t2')],
      'idle'
    )
    const idleGroup = completedTurnBlocks[1]
    if (idleGroup.kind !== 'non-text-group') {
      throw new Error('Expected non-text-group')
    }
    expect(idleGroup.active).toBe(false)

    const followedByTextBlocks = buildChatRenderBlocks(
      [
        tool('t1'),
        tool('t2'),
        message('a1', { text: 'progress', streaming: true }),
        tool('t3'),
        tool('t4', { status: 'running' })
      ],
      'running'
    )
    const earlierGroup = followedByTextBlocks[0]
    const trailingGroup = followedByTextBlocks[2]
    if (earlierGroup.kind !== 'non-text-group' || trailingGroup.kind !== 'non-text-group') {
      throw new Error('Expected non-text-groups')
    }
    expect(earlierGroup.active).toBe(false)
    expect(trailingGroup.active).toBe(true)
  })
})
