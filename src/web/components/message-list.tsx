import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowDown, ChevronRight, Loader2 } from 'lucide-react'
import { Collapsible } from 'radix-ui'

import type { SessionActivity, SessionStatus } from '@core/protocol'
import type { ChatItem, ChatMessageItem, ChatNoticeItem } from '@core/session-state'
import type { SendPhase } from '@/hooks/use-shumi'
import {
  distanceFromBottom,
  geometryOf,
  nextFollowingEnd,
  readerGestureLeavesEnd,
  shouldShowJumpToLatest
} from '@/lib/autoscroll'
import {
  groupChatTurns,
  summarizeProcessEntries,
  type ChatTurn,
  type ProcessEntry
} from '@/lib/chat-groups'
import { cn } from '@/lib/utils'
import { Markdown } from './markdown'
import { CopyButton, ProcessEntriesList, TurnDiffRollup, WorkRunBlock } from './tool-views'

type MessageListProps = {
  items: ChatItem[]
  pendingMessageIds?: ReadonlySet<string>
  sessionKey?: string | null
  status?: SessionStatus
  activity?: SessionActivity | null
  sendPhase?: SendPhase
  turnStartedAt?: number | null
  hasPendingRequest?: boolean
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  if (total < 60) return `${total}s`
  const mins = Math.floor(total / 60)
  const secs = total % 60
  if (mins < 60) return `${mins}m ${secs}s`
  const hours = Math.floor(mins / 60)
  return `${hours}h ${mins % 60}m ${secs}s`
}

function useElapsedSeconds(startedAt: number | null, active: boolean): number {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, startedAt])

  if (!active || startedAt === null) return 0
  return Math.max(0, Math.floor((now - startedAt) / 1000))
}

function formatActivityLabel(activity: SessionActivity): string | null {
  switch (activity.kind) {
    case 'thinking':
      return activity.label ? `Thinking · ${activity.label}` : 'Thinking'
    case 'tool':
      return activity.label ?? 'Running tool'
    case 'compacting':
      return activity.label ?? 'Compacting'
    case 'waiting':
      return activity.label ?? 'Waiting'
    case 'responding':
      return null
  }
}

const NoticeRow = memo(function NoticeRow({ notice }: { notice: ChatNoticeItem }) {
  return (
    <div
      className={cn(
        'flex items-center gap-2 rounded-lg border px-3 py-2 text-xs',
        notice.level === 'error'
          ? 'border-destructive/30 bg-destructive/10 text-destructive'
          : notice.level === 'warning'
            ? 'border-agent-question/30 bg-agent-question/10 text-agent-question-text'
            : 'border-border bg-muted/60 text-chat-foreground-faint'
      )}
    >
      <AlertCircle className="size-3.5 shrink-0" />
      <span className="select-text">{notice.message}</span>
    </div>
  )
})

const AssistantProse = memo(function AssistantProse({ message }: { message: ChatMessageItem }) {
  return (
    <div className="group/assistant relative min-w-0">
      <Markdown content={message.text} streaming={message.streaming} />
      {!message.streaming && message.text.trim().length > 0 && (
        <div className="mt-1 flex items-center opacity-0 transition-opacity group-hover/assistant:opacity-100 focus-within:opacity-100">
          <CopyButton text={message.text} label="Copy message" />
        </div>
      )}
    </div>
  )
})

function collectAllProcessEntries(turn: ChatTurn): ProcessEntry[] {
  const all: ProcessEntry[] = []
  for (const block of turn.workBlocks) {
    if (block.kind === 'process') {
      all.push(...block.entries)
    }
  }
  return all
}

const TurnSection = memo(function TurnSection({
  turn,
  isLastTurn,
  userPending,
  status,
  activity,
  sendPhase,
  turnStartedAt,
  hasPendingRequest
}: {
  turn: ChatTurn
  isLastTurn: boolean
  userPending: boolean
  status: SessionStatus
  activity: SessionActivity | null
  sendPhase: SendPhase
  turnStartedAt: number | null
  hasPendingRequest: boolean
}) {
  const effectiveActivity =
    isLastTurn && activity && !(activity.kind === 'waiting' && hasPendingRequest) ? activity : null
  const showSendPhase = isLastTurn && !effectiveActivity && sendPhase !== null
  const showRunning =
    isLastTurn && !effectiveActivity && !showSendPhase && status === 'running' && !hasPendingRequest
  const isLive = turn.active || effectiveActivity !== null || showSendPhase || showRunning

  const [expanded, setExpanded] = useState(isLive)
  const userToggledRef = useRef(false)
  const prevLiveRef = useRef(isLive)

  useEffect(() => {
    if (isLive && !prevLiveRef.current) {
      if (!userToggledRef.current) setExpanded(true)
    } else if (!isLive && prevLiveRef.current) {
      if (!userToggledRef.current) setExpanded(false)
    }
    prevLiveRef.current = isLive
  }, [isLive])

  const handleToggle = (next: boolean): void => {
    userToggledRef.current = true
    setExpanded(next)
  }

  const clockStart = isLive
    ? effectiveActivity
      ? (effectiveActivity.startedAt ?? turnStartedAt)
      : showRunning
        ? turnStartedAt
        : null
    : null
  const elapsed = useElapsedSeconds(clockStart, isLive && clockStart !== null)

  const hasWork = turn.workBlocks.length > 0
  const showTurnBar = isLive || hasWork

  const allProcessEntries = useMemo(() => collectAllProcessEntries(turn), [turn])
  const settledSummary = useMemo(
    () => (hasWork ? summarizeProcessEntries(allProcessEntries, false) : null),
    [hasWork, allProcessEntries]
  )

  const liveKind = effectiveActivity ? effectiveActivity.kind : (sendPhase ?? 'running')
  const liveLabel = effectiveActivity
    ? formatActivityLabel(effectiveActivity)
    : sendPhase === 'starting'
      ? 'Starting…'
      : sendPhase === 'sending'
        ? 'Sending…'
        : clockStart !== null && elapsed >= 1
          ? `Working for ${formatDuration(elapsed)}`
          : 'Waiting…'

  const settledLabel = useMemo(() => {
    const parts: string[] = []
    if (turn.durationSeconds !== null) {
      parts.push(`Worked for ${formatDuration(turn.durationSeconds)}`)
    }
    if (settledSummary?.sentence) {
      parts.push(settledSummary.sentence)
    }
    return parts.join(' · ') || 'Worked'
  }, [turn.durationSeconds, settledSummary])

  const singlePureProcessBlock =
    turn.workBlocks.length === 1 && turn.workBlocks[0].kind === 'process'
      ? turn.workBlocks[0]
      : null

  return (
    <article data-turn-id={turn.id} className="flex flex-col gap-3">
      {turn.userMessage && (
        <div className="flex justify-end">
          <div
            className={cn(
              'max-w-[85%] rounded-2xl border border-chat-user-border bg-chat-user-surface px-4 py-2.5 text-[14px] leading-6 whitespace-pre-wrap break-words select-text text-chat-foreground transition-opacity',
              userPending && 'opacity-70'
            )}
          >
            {turn.userMessage.text}
          </div>
        </div>
      )}

      {showTurnBar && (
        <Collapsible.Root open={expanded} onOpenChange={handleToggle} className="flex flex-col">
          <Collapsible.Trigger
            disabled={!hasWork}
            data-turn-status={isLive ? 'active' : 'settled'}
            data-live-status={isLive ? liveKind : undefined}
            className={cn(
              'flex min-h-6.5 w-fit max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-xs text-chat-foreground-faint tabular-nums transition-colors',
              hasWork && 'hover:text-foreground',
              !hasWork && 'cursor-default'
            )}
          >
            {isLive ? (
              liveKind === 'responding' ? (
                <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-agent-working" />
              ) : (
                <Loader2 className="size-3.5 shrink-0 animate-spin text-agent-working" />
              )
            ) : null}

            <span className="min-w-0 truncate">
              {isLive
                ? (liveLabel ??
                  (clockStart !== null && elapsed >= 1
                    ? `Working for ${formatDuration(elapsed)}`
                    : 'Working'))
                : settledLabel}
            </span>

            {isLive &&
              liveLabel &&
              liveKind !== 'running' &&
              clockStart !== null &&
              elapsed >= 1 && (
                <span className="shrink-0 font-mono text-2xs text-chat-foreground-faint/75">
                  {formatDuration(elapsed)}
                </span>
              )}

            {!isLive && settledSummary && settledSummary.failedCount > 0 && (
              <span className="shrink-0 font-mono text-2xs text-destructive">
                {settledSummary.failedCount} failed
              </span>
            )}

            {hasWork && (
              <ChevronRight
                className={cn(
                  'size-3.5 shrink-0 text-chat-foreground-faint/70 transition-transform',
                  expanded && 'rotate-90'
                )}
              />
            )}
          </Collapsible.Trigger>

          {hasWork && (
            <Collapsible.Content className="shumi-collapsible pt-2 pb-1">
              {singlePureProcessBlock ? (
                <ProcessEntriesList entries={singlePureProcessBlock.entries} />
              ) : (
                <div className="flex flex-col gap-2.5">
                  {turn.workBlocks.map((block) =>
                    block.kind === 'process' ? (
                      <WorkRunBlock key={block.id} entries={block.entries} active={block.active} />
                    ) : block.kind === 'message' ? (
                      <div key={block.message.id} className="text-chat-foreground/90">
                        <Markdown
                          content={block.message.text}
                          streaming={block.message.streaming}
                        />
                      </div>
                    ) : null
                  )}
                </div>
              )}
            </Collapsible.Content>
          )}
        </Collapsible.Root>
      )}

      {turn.finalMessage && <AssistantProse message={turn.finalMessage} />}

      {turn.changedFiles.length > 0 && (
        <TurnDiffRollup
          files={turn.changedFiles}
          totalAdded={turn.totalAdded}
          totalRemoved={turn.totalRemoved}
        />
      )}

      {turn.notices.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {turn.notices.map((notice) => (
            <NoticeRow key={notice.id} notice={notice} />
          ))}
        </div>
      )}
    </article>
  )
})

export function MessageList({
  items,
  pendingMessageIds,
  sessionKey = null,
  status = 'idle',
  activity = null,
  sendPhase = null,
  turnStartedAt = null,
  hasPendingRequest = false
}: MessageListProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const followingRef = useRef(true)
  const programmaticScrollRef = useRef(false)
  const prevDistanceRef = useRef(0)
  const [showJump, setShowJump] = useState(false)

  const turns = useMemo(
    () => groupChatTurns(items, { status, turnStartedAt }),
    [items, status, turnStartedAt]
  )

  const syncJumpButton = useCallback((el: HTMLElement) => {
    const geom = geometryOf(el)
    const next = shouldShowJumpToLatest(followingRef.current, geom)
    setShowJump((prev) => (prev === next ? prev : next))
  }, [])

  const scrollToTail = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = containerRef.current
    if (!el) return
    followingRef.current = true
    programmaticScrollRef.current = true
    prevDistanceRef.current = 0
    if (behavior === 'smooth') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } else {
      el.scrollTop = el.scrollHeight
    }
    setShowJump(false)
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false
    })
  }, [])

  const handleScroll = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const geom = geometryOf(el)
    const dist = distanceFromBottom(geom)
    followingRef.current = nextFollowingEnd({
      following: followingRef.current,
      programmatic: programmaticScrollRef.current,
      geometry: geom,
      previousDistanceFromEnd: prevDistanceRef.current
    })
    prevDistanceRef.current = dist
    syncJumpButton(el)
  }, [syncJumpButton])

  const handleWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      const el = containerRef.current
      if (!el) return
      const geom = geometryOf(el)
      if (
        readerGestureLeavesEnd(
          { kind: 'wheel', deltaY: event.deltaY, zoom: event.ctrlKey || event.metaKey },
          geom
        )
      ) {
        followingRef.current = false
        syncJumpButton(el)
      }
    },
    [syncJumpButton]
  )

  const handleTouchMove = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const geom = geometryOf(el)
    if (readerGestureLeavesEnd({ kind: 'touch-drag' }, geom)) {
      followingRef.current = false
      syncJumpButton(el)
    }
  }, [syncJumpButton])

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const el = containerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const clickedScrollbar = event.clientX >= rect.left + el.clientWidth
      if (clickedScrollbar && readerGestureLeavesEnd({ kind: 'scrollbar-press' }, geometryOf(el))) {
        followingRef.current = false
        syncJumpButton(el)
      }
    },
    [syncJumpButton]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const el = containerRef.current
      if (!el) return
      if (
        readerGestureLeavesEnd(
          { kind: 'key', key: event.key, shift: event.shiftKey },
          geometryOf(el)
        )
      ) {
        followingRef.current = false
        syncJumpButton(el)
      }
    },
    [syncJumpButton]
  )

  useEffect(() => {
    scrollToTail('auto')
  }, [sessionKey, scrollToTail])

  const lastUserMessageId = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]
      if (item.kind === 'message' && item.role === 'user') return item.id
    }
    return null
  }, [items])

  useEffect(() => {
    if (!lastUserMessageId) return
    scrollToTail('auto')
  }, [lastUserMessageId, scrollToTail])

  useEffect(() => {
    if (!followingRef.current) return
    scrollToTail('auto')
  }, [turns, status, activity, sendPhase, scrollToTail])

  useEffect(() => {
    const content = contentRef.current
    if (!content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!followingRef.current) {
        const el = containerRef.current
        if (el) syncJumpButton(el)
        return
      }
      scrollToTail('auto')
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [scrollToTail, syncJumpButton])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onTouchMove={handleTouchMove}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-5 pt-6 pb-8"
      >
        <div ref={contentRef} className="mx-auto flex w-full max-w-[48rem] flex-col gap-7">
          {turns.map((turn, idx) => (
            <TurnSection
              key={turn.id}
              turn={turn}
              isLastTurn={idx === turns.length - 1}
              userPending={
                turn.userMessage ? (pendingMessageIds?.has(turn.userMessage.id) ?? false) : false
              }
              status={status}
              activity={activity}
              sendPhase={sendPhase}
              turnStartedAt={turnStartedAt}
              hasPendingRequest={hasPendingRequest}
            />
          ))}
        </div>
      </div>

      {showJump && (
        <button
          type="button"
          onClick={() => scrollToTail('smooth')}
          aria-label="Scroll to bottom"
          title="Scroll to bottom"
          className="absolute right-6 bottom-3 flex size-8 items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-[var(--shadow-floating)] transition-all hover:bg-accent hover:text-foreground"
        >
          <ArrowDown className="size-4" />
        </button>
      )}
    </div>
  )
}
