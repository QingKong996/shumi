import { memo, useEffect, useRef, useState } from 'react'
import { Brain, Check, ChevronRight, Loader2, X } from 'lucide-react'
import { Collapsible } from 'radix-ui'

import type { ToolCallData } from '@core/protocol'
import { formatToolDuration } from '@core/vendor/orca-tools'
import {
  extractReasoningHeadline,
  summarizeProcessEntries,
  type ProcessEntry
} from '@/lib/chat-groups'
import { cn } from '@/lib/utils'
import { Markdown } from './markdown'
import { hasToolBody, ToolDetailBody, ToolIcon } from './tool-detail-body'

export { CopyButton, DiffLineCounts, EditFileLines, TurnDiffRollup } from './diff-views'

export const ToolRow = memo(function ToolRow({ tool }: { tool: ToolCallData }) {
  const [open, setOpen] = useState(tool.status === 'running')
  const expandable = hasToolBody(tool)
  const duration =
    tool.durationMs != null && tool.durationMs >= 100 ? formatToolDuration(tool.durationMs) : null

  return (
    <Collapsible.Root open={open} onOpenChange={setOpen}>
      <Collapsible.Trigger
        disabled={!expandable}
        className="group/tool-line flex min-h-6.5 w-full items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-[13px] text-chat-foreground-faint transition-colors hover:bg-accent/40 hover:text-foreground disabled:cursor-default disabled:hover:bg-transparent"
      >
        <ToolIcon
          kind={tool.kind}
          className={
            tool.status === 'failed' ? 'text-destructive/80' : 'text-chat-foreground-faint'
          }
        />
        <span className="min-w-0 flex-1 truncate text-chat-foreground">{tool.title}</span>
        {tool.subtitle && tool.subtitle !== tool.title && (
          <span className="hidden max-w-52 truncate font-mono text-2xs text-chat-foreground-faint/75 sm:inline">
            {tool.subtitle}
          </span>
        )}
        {duration && (
          <span className="shrink-0 font-mono text-2xs tabular-nums text-chat-foreground-faint/70">
            {duration}
          </span>
        )}
        {tool.status === 'running' ? (
          <Loader2 className="size-3 shrink-0 animate-spin text-agent-working" />
        ) : tool.status === 'failed' ? (
          <X className="size-3 shrink-0 text-destructive" />
        ) : null}
        {expandable && (
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-chat-foreground-faint/70 transition-transform',
              open && 'rotate-90'
            )}
          />
        )}
      </Collapsible.Trigger>

      {expandable && (
        <Collapsible.Content className="shumi-collapsible mt-1 mb-1.5 ml-5">
          <ToolDetailBody tool={tool} />
        </Collapsible.Content>
      )}
    </Collapsible.Root>
  )
})

export function ProcessEntriesList({ entries }: { entries: readonly ProcessEntry[] }) {
  const visible = entries.filter((e) => e.kind === 'tool' || e.text.trim().length > 0)
  if (visible.length === 0) return null

  return (
    <div className="flex flex-col gap-1">
      {visible.map((entry) =>
        entry.kind === 'reasoning' ? (
          <div key={entry.id} className="flex gap-2 px-1.5 py-1 text-xs text-chat-foreground-faint">
            <Brain className="mt-0.5 size-3.5 shrink-0 opacity-70" />
            <div className="min-w-0 flex-1">
              <Markdown content={entry.text} streaming={entry.streaming} compact />
            </div>
          </div>
        ) : (
          <ToolRow key={entry.tool.id} tool={entry.tool.tool} />
        )
      )}
    </div>
  )
}

export const WorkRunBlock = memo(function WorkRunBlock({
  entries,
  active
}: {
  entries: readonly ProcessEntry[]
  active: boolean
}) {
  const [open, setOpen] = useState(active)
  const userToggledRef = useRef(false)
  const prevActiveRef = useRef(active)

  useEffect(() => {
    if (active && !prevActiveRef.current) {
      if (!userToggledRef.current) setOpen(true)
    } else if (!active && prevActiveRef.current) {
      if (!userToggledRef.current) setOpen(false)
    }
    prevActiveRef.current = active
  }, [active])

  const handleOpenChange = (next: boolean): void => {
    userToggledRef.current = true
    setOpen(next)
  }

  const summary = summarizeProcessEntries(entries, active)
  const reasoningEntries = entries.filter((e) => e.kind === 'reasoning')
  const latestReasoning = reasoningEntries[reasoningEntries.length - 1]
  const liveHeadline =
    active && latestReasoning?.text ? extractReasoningHeadline(latestReasoning.text) : null
  const visibleEntries = entries.filter((e) => e.kind === 'tool' || e.text.trim().length > 0)

  return (
    <Collapsible.Root open={open} onOpenChange={handleOpenChange} className="flex flex-col">
      <Collapsible.Trigger
        disabled={visibleEntries.length === 0}
        className="group/run flex min-h-6.5 w-fit max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-[13px] text-chat-foreground-faint transition-colors hover:text-foreground disabled:cursor-default"
      >
        {active ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-agent-working" />
        ) : summary.allSucceeded ? (
          <Check className="size-3 shrink-0 text-chat-foreground-faint/80" />
        ) : (
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 transition-transform',
              visibleEntries.length === 0 && 'opacity-0',
              open && 'rotate-90'
            )}
          />
        )}
        <span className={cn('truncate', active && 'text-chat-foreground')}>{summary.sentence}</span>
        {!open && liveHeadline && summary.toolCount === 0 && (
          <span className="min-w-0 truncate text-xs text-chat-foreground-faint/80">
            · {liveHeadline}
          </span>
        )}
        {summary.failedCount > 0 && (
          <span className="shrink-0 font-mono text-2xs text-destructive">
            {summary.failedCount} failed
          </span>
        )}
        {!active && summary.allSucceeded && visibleEntries.length > 0 && (
          <ChevronRight
            className={cn(
              'size-3 shrink-0 text-chat-foreground-faint/60 transition-transform',
              open && 'rotate-90'
            )}
          />
        )}
      </Collapsible.Trigger>

      {visibleEntries.length > 0 && (
        <Collapsible.Content className="shumi-collapsible mt-1 ml-2 border-l border-border/80 pl-2.5">
          <ProcessEntriesList entries={entries} />
        </Collapsible.Content>
      )}
    </Collapsible.Root>
  )
})
