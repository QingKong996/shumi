import {
  Bot,
  Check,
  Circle,
  ExternalLink,
  FileDiff,
  FileText,
  FolderOpen,
  Globe,
  Image,
  ListChecks,
  Loader2,
  Plug,
  Search,
  Terminal,
  Wrench
} from 'lucide-react'

import type { ToolCallData, ToolKind } from '@core/protocol'
import { cn } from '@/lib/utils'
import { FileChangeBlock } from './diff-views'

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function ToolIcon({ kind, className }: { kind: ToolKind; className?: string }) {
  const cls = cn('size-3.5 shrink-0', className)
  switch (kind) {
    case 'command':
      return <Terminal className={cls} />
    case 'read':
      return <FileText className={cls} />
    case 'search':
      return <Search className={cls} />
    case 'list':
      return <FolderOpen className={cls} />
    case 'file_change':
      return <FileDiff className={cls} />
    case 'web_search':
      return <Globe className={cls} />
    case 'todo':
      return <ListChecks className={cls} />
    case 'image_gen':
      return <Image className={cls} />
    case 'mcp':
      return <Plug className={cls} />
    case 'agent':
      return <Bot className={cls} />
    default:
      return <Wrench className={cls} />
  }
}

export function hasToolBody(tool: ToolCallData): boolean {
  const { detail } = tool
  switch (detail.kind) {
    case 'command':
      return Boolean(
        detail.command || detail.output || (detail.actions && detail.actions.length > 0)
      )
    case 'file_change':
      return detail.files.length > 0 || Boolean(detail.output)
    case 'read':
      return Boolean(detail.path || (detail.paths && detail.paths.length > 0) || detail.output)
    case 'search':
      return Boolean(
        detail.query ||
        (detail.queries && detail.queries.length > 0) ||
        detail.path ||
        (detail.paths && detail.paths.length > 0) ||
        detail.output
      )
    case 'list':
      return Boolean(detail.path || (detail.paths && detail.paths.length > 0) || detail.output)
    case 'web_search':
      return Boolean(
        detail.query ||
        (detail.queries && detail.queries.length > 0) ||
        detail.url ||
        detail.pattern ||
        detail.output ||
        (detail.results && detail.results.length > 0)
      )
    case 'todo':
      return detail.items.length > 0 || Boolean(detail.explanation)
    case 'image_gen':
      return Boolean(detail.prompt || detail.savedPath || detail.error || detail.output)
    case 'mcp':
      return Boolean(detail.arguments !== undefined || detail.output || detail.error)
    case 'agent':
      return Boolean(
        detail.prompt ||
        detail.agentPath ||
        detail.agentThreadId ||
        (detail.agents && detail.agents.length > 0) ||
        (detail.receiverIds && detail.receiverIds.length > 0) ||
        detail.output
      )
    case 'generic':
      return Boolean(detail.input !== undefined || detail.output)
  }
}

export function ToolDetailBody({ tool }: { tool: ToolCallData }) {
  const { detail } = tool

  switch (detail.kind) {
    case 'command':
      return (
        <div className="overflow-hidden rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface">
          {detail.command && (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--chat-code-border)] px-2.5 py-1.5 font-mono text-xs text-foreground select-text">
              <span className="min-w-0 flex-1 break-all">$ {detail.command}</span>
              {detail.exitCode !== null && detail.exitCode !== undefined && (
                <span
                  className={cn(
                    'shrink-0 text-2xs tabular-nums',
                    detail.exitCode === 0 ? 'text-muted-foreground' : 'text-destructive'
                  )}
                >
                  exit {detail.exitCode}
                </span>
              )}
            </div>
          )}
          {detail.actions && detail.actions.length > 0 && (
            <div className="flex flex-wrap gap-1 border-b border-[var(--chat-code-border)] px-2.5 py-1.5">
              {detail.actions.map((action, idx) => (
                <span
                  key={`${action}-${idx}`}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground"
                >
                  {action}
                </span>
              ))}
            </div>
          )}
          {detail.output && (
            <pre className="scrollbar-sleek max-h-64 overflow-auto p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
              {detail.output}
            </pre>
          )}
        </div>
      )

    case 'file_change':
      return <FileChangeBlock files={detail.files} output={detail.output} />

    case 'read':
    case 'list': {
      const pathList =
        detail.paths && detail.paths.length > 1 ? detail.paths : detail.path ? [detail.path] : []
      return (
        <div className="overflow-hidden rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface">
          {pathList.length > 0 && (
            <div className="flex flex-col gap-0.5 border-b border-[var(--chat-code-border)] px-2.5 py-1.5 font-mono text-xs text-muted-foreground select-text">
              {pathList.map((p) => (
                <div key={p} className="break-all">
                  {p}
                </div>
              ))}
            </div>
          )}
          {detail.output && (
            <pre className="scrollbar-sleek max-h-64 overflow-auto p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
              {detail.output}
            </pre>
          )}
        </div>
      )
    }

    case 'search': {
      const queries =
        detail.queries && detail.queries.length > 1
          ? detail.queries
          : detail.query
            ? [detail.query]
            : []
      const paths =
        detail.paths && detail.paths.length > 1 ? detail.paths : detail.path ? [detail.path] : []
      return (
        <div className="overflow-hidden rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface">
          {(queries.length > 0 || paths.length > 0) && (
            <div className="flex flex-wrap gap-2 border-b border-[var(--chat-code-border)] px-2.5 py-1.5 font-mono text-xs text-muted-foreground select-text">
              {queries.map((q) => (
                <span key={q}>{q}</span>
              ))}
              {paths.map((p) => (
                <span key={p} className="opacity-70">
                  {p}
                </span>
              ))}
            </div>
          )}
          {detail.output && (
            <pre className="scrollbar-sleek max-h-64 overflow-auto p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
              {detail.output}
            </pre>
          )}
        </div>
      )
    }

    case 'web_search': {
      const queries =
        detail.queries && detail.queries.length > 1
          ? detail.queries
          : detail.query
            ? [detail.query]
            : []
      return (
        <div className="overflow-hidden rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface">
          {(detail.url || detail.pattern) && (
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--chat-code-border)] px-2.5 py-1.5 text-xs select-text">
              {detail.pattern && (
                <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-foreground">
                  {detail.pattern}
                </span>
              )}
              {detail.url &&
                (isSafeHttpUrl(detail.url) ? (
                  <a
                    href={detail.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-w-0 items-center gap-1 font-mono text-foreground hover:underline"
                  >
                    <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate">{detail.url}</span>
                  </a>
                ) : (
                  <span className="truncate font-mono text-muted-foreground">{detail.url}</span>
                ))}
            </div>
          )}
          {queries.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--chat-code-border)] px-2.5 py-1.5 font-mono text-xs text-muted-foreground select-text">
              {queries.map((q) => (
                <span
                  key={q}
                  className={cn(
                    queries.length > 1 && 'rounded border border-border bg-muted/40 px-1.5 py-0.5'
                  )}
                >
                  {q}
                </span>
              ))}
            </div>
          )}
          {detail.results && detail.results.length > 0 && (
            <div className="flex flex-col gap-1 border-b border-[var(--chat-code-border)] px-2.5 py-2 text-xs">
              {detail.results.map((item) => (
                <a
                  key={item.url}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1.5 text-foreground hover:underline"
                >
                  <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">{item.title}</span>
                </a>
              ))}
            </div>
          )}
          {detail.output && (
            <pre className="scrollbar-sleek max-h-64 overflow-auto p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
              {detail.output}
            </pre>
          )}
        </div>
      )
    }

    case 'todo':
      return (
        <div className="overflow-hidden rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface select-text">
          {detail.explanation && (
            <div className="border-b border-[var(--chat-code-border)] px-2.5 py-1.5 text-xs text-muted-foreground">
              {detail.explanation}
            </div>
          )}
          <div className="flex flex-col gap-1 px-2.5 py-2 text-xs">
            {detail.items.map((item, idx) => (
              <div key={`${item.text}-${idx}`} className="flex items-start gap-2">
                {item.status === 'completed' ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-status-success" />
                ) : item.status === 'in_progress' ? (
                  <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-agent-working" />
                ) : (
                  <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />
                )}
                <span
                  className={cn(
                    'min-w-0 flex-1 break-words',
                    item.status === 'completed'
                      ? 'text-muted-foreground line-through'
                      : item.status === 'in_progress'
                        ? 'font-medium text-foreground'
                        : 'text-chat-foreground'
                  )}
                >
                  {item.text}
                </span>
              </div>
            ))}
          </div>
        </div>
      )

    case 'image_gen':
      return (
        <div className="flex flex-col gap-1.5 select-text">
          {(detail.prompt || detail.savedPath) && (
            <div className="overflow-hidden rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface">
              {detail.savedPath && (
                <div className="border-b border-[var(--chat-code-border)] px-2.5 py-1.5 font-mono text-xs text-muted-foreground break-all">
                  {detail.savedPath}
                </div>
              )}
              {detail.prompt && (
                <div className="px-2.5 py-2 text-xs whitespace-pre-wrap break-words text-chat-foreground">
                  {detail.prompt}
                </div>
              )}
            </div>
          )}
          {detail.error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 font-mono text-xs text-destructive">
              {detail.error}
            </div>
          )}
          {detail.output && (
            <pre className="scrollbar-sleek max-h-48 overflow-auto rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface p-2.5 font-mono text-xs whitespace-pre-wrap break-all text-chat-foreground">
              {detail.output}
            </pre>
          )}
        </div>
      )

    case 'mcp':
      return (
        <div className="flex flex-col gap-1.5">
          {detail.arguments !== undefined && detail.arguments !== null && (
            <pre className="scrollbar-sleek max-h-40 overflow-auto rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-muted-foreground">
              {JSON.stringify(detail.arguments, null, 2)}
            </pre>
          )}
          {detail.error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 font-mono text-xs text-destructive select-text">
              {detail.error}
            </div>
          )}
          {detail.output && (
            <pre className="scrollbar-sleek max-h-64 overflow-auto rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
              {detail.output}
            </pre>
          )}
        </div>
      )

    case 'agent': {
      const meta = [
        detail.agentPath,
        detail.model,
        detail.reasoningEffort,
        detail.agentThreadId
      ].filter((part): part is string => Boolean(part))
      return (
        <div className="flex flex-col gap-2 rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface p-2.5 text-xs select-text">
          {meta.length > 0 && (
            <div className="flex flex-wrap gap-1.5 font-mono text-2xs text-muted-foreground">
              {meta.map((entry) => (
                <span
                  key={entry}
                  className="rounded border border-border bg-muted/40 px-1.5 py-0.5"
                >
                  {entry}
                </span>
              ))}
            </div>
          )}
          {detail.prompt && (
            <div className="whitespace-pre-wrap break-words text-chat-foreground">
              {detail.prompt}
            </div>
          )}
          {detail.agents && detail.agents.length > 0 && (
            <div className="flex flex-col gap-1 border-t border-[var(--chat-code-border)] pt-2">
              {detail.agents.map((agent) => (
                <div key={agent.id} className="flex items-start gap-2 font-mono text-2xs">
                  <span className="shrink-0 text-muted-foreground">{agent.id}</span>
                  <span
                    className={cn(
                      'shrink-0 rounded border border-border px-1 py-0.25',
                      agent.status === 'completed'
                        ? 'text-status-success'
                        : agent.status === 'errored'
                          ? 'text-destructive'
                          : agent.status === 'running'
                            ? 'text-agent-working'
                            : 'text-muted-foreground'
                    )}
                  >
                    {agent.status}
                  </span>
                  {agent.message && (
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words font-sans text-xs text-chat-foreground">
                      {agent.message}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {(!detail.agents || detail.agents.length === 0) &&
            detail.receiverIds &&
            detail.receiverIds.length > 0 && (
              <div className="flex flex-wrap gap-1 border-t border-[var(--chat-code-border)] pt-2 font-mono text-2xs text-muted-foreground">
                {detail.receiverIds.map((rid) => (
                  <span
                    key={rid}
                    className="rounded border border-border bg-muted/40 px-1.5 py-0.5"
                  >
                    {rid}
                  </span>
                ))}
              </div>
            )}
          {detail.output && (
            <pre className="scrollbar-sleek max-h-48 overflow-auto border-t border-[var(--chat-code-border)] pt-2 font-mono text-xs whitespace-pre-wrap break-all text-muted-foreground">
              {detail.output}
            </pre>
          )}
        </div>
      )
    }

    case 'generic':
      return (
        <div className="flex flex-col gap-1.5">
          {detail.output && (
            <pre className="scrollbar-sleek max-h-64 overflow-auto rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
              {detail.output}
            </pre>
          )}
          {!detail.output && detail.input !== undefined && (
            <pre className="scrollbar-sleek max-h-40 overflow-auto rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-muted-foreground">
              {JSON.stringify(detail.input, null, 2)}
            </pre>
          )}
        </div>
      )
  }
}
