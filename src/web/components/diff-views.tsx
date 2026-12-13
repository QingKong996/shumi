import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Copy, FileMinus2, FilePen, FilePlus2 } from 'lucide-react'
import { Collapsible } from 'radix-ui'

import type { ToolFileDiff } from '@core/protocol'
import {
  nativeChatEditFileBaseName,
  nativeChatEditGutterChars,
  unifiedLineNumber
} from '@core/vendor/orca-tools'
import type { TurnDiffFileSummary } from '@/lib/chat-groups'
import { cn } from '@/lib/utils'

const TURN_DIFF_FILE_LIMIT = 8

function patchTextFromFile(file: ToolFileDiff): string {
  return file.lines
    .map((line) => {
      if (line.kind === 'gap') return '...'
      const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
      return `${sign}${line.text}`
    })
    .join('\n')
}

export function CopyButton({
  text,
  label = 'Copy',
  className
}: {
  text: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const copy = useCallback(() => {
    if (!text) return
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1500)
    })
  }, [text])

  if (!text) return null

  return (
    <button
      type="button"
      onClick={copy}
      title={copied ? 'Copied' : label}
      aria-label={copied ? 'Copied' : label}
      className={cn(
        'flex size-6 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent/60 hover:text-foreground',
        className
      )}
    >
      {copied ? <Check className="size-3.5 text-status-success" /> : <Copy className="size-3.5" />}
    </button>
  )
}

function ChangeKindIcon({ kind }: { kind: ToolFileDiff['changeKind'] }) {
  const cls = 'size-3.5 shrink-0 text-chat-foreground-faint'
  if (kind === 'added') return <FilePlus2 className={cls} />
  if (kind === 'deleted') return <FileMinus2 className={cls} />
  return <FilePen className={cls} />
}

export function DiffLineCounts({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null
  return (
    <span className="flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
      {added > 0 && <span className="text-status-success">+{added}</span>}
      {removed > 0 && <span className="text-destructive">-{removed}</span>}
    </span>
  )
}

export function EditFileLines({ file }: { file: ToolFileDiff }) {
  const gutterChars = nativeChatEditGutterChars(file)

  return (
    <div className="scrollbar-sleek max-h-72 overflow-auto rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface py-1 font-mono text-xs leading-5 select-text">
      {file.lines.map((line, idx) => {
        if (line.kind === 'gap') {
          return (
            <div
              key={idx}
              className="border-y border-[var(--chat-code-border)] bg-chat-code-surface py-0.5 text-center text-2xs text-chat-foreground-faint select-none"
            >
              ⋯
            </div>
          )
        }

        const lineNo = file.lineNumbersKnown ? unifiedLineNumber(line) : null
        const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '

        return (
          <div
            key={idx}
            className={cn(
              'flex items-start',
              line.kind === 'add' && 'bg-[var(--diff-added-bg)]',
              line.kind === 'del' && 'bg-[var(--diff-removed-bg)]'
            )}
          >
            {gutterChars > 0 && (
              <span
                style={{ width: `${gutterChars + 1}ch` }}
                className={cn(
                  'shrink-0 pr-2 text-right tabular-nums text-chat-foreground-faint/75 select-none',
                  line.kind === 'add' && 'bg-[var(--diff-added-gutter)]',
                  line.kind === 'del' && 'bg-[var(--diff-removed-gutter)]',
                  line.kind === 'context' && 'bg-chat-code-surface'
                )}
              >
                {lineNo ?? ''}
              </span>
            )}
            <span
              className={cn(
                'w-4 shrink-0 text-center select-none',
                line.kind === 'add' && 'text-status-success',
                line.kind === 'del' && 'text-destructive',
                line.kind === 'context' && 'text-chat-foreground-faint/50'
              )}
            >
              {sign}
            </span>
            <span className="min-w-0 flex-1 pr-2 whitespace-pre-wrap break-all text-chat-foreground">
              {line.text || ' '}
            </span>
          </div>
        )
      })}
      {file.truncated && (
        <div className="px-2.5 py-1 text-2xs text-chat-foreground-faint">… truncated</div>
      )}
    </div>
  )
}

export function FileChangeBlock({ files, output }: { files: ToolFileDiff[]; output?: string }) {
  return (
    <div className="flex flex-col gap-2">
      {files.map((file, idx) => (
        <div key={`${file.path}-${idx}`} className="flex flex-col gap-1">
          <div className="flex items-center gap-2 px-1 text-xs">
            <ChangeKindIcon kind={file.changeKind} />
            <span className="min-w-0 flex-1 truncate font-mono text-chat-foreground">
              {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
            </span>
            <DiffLineCounts added={file.added} removed={file.removed} />
            {file.lines.length > 0 && (
              <CopyButton text={patchTextFromFile(file)} label="Copy diff" />
            )}
          </div>
          {file.lines.length > 0 && <EditFileLines file={file} />}
        </div>
      ))}
      {output && (
        <pre className="scrollbar-sleek max-h-48 overflow-auto rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
          {output}
        </pre>
      )}
    </div>
  )
}

function TurnDiffFileRow({ file }: { file: TurnDiffFileSummary }) {
  const [open, setOpen] = useState(false)
  const name = nativeChatEditFileBaseName(file.path)
  const dirPrefix = file.path.slice(0, Math.max(0, file.path.length - name.length))
  const hasLines = file.patches.some((patch) => patch.lines.length > 0)

  return (
    <Collapsible.Root open={open} onOpenChange={setOpen}>
      <Collapsible.Trigger
        disabled={!hasLines}
        title={file.path}
        className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs transition-colors hover:bg-accent/50 disabled:cursor-default disabled:hover:bg-transparent"
      >
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-chat-foreground-faint transition-transform',
            !hasLines && 'opacity-0',
            open && 'rotate-90'
          )}
        />
        <ChangeKindIcon kind={file.changeKind} />
        <span className="max-w-[60%] shrink-0 truncate font-mono font-medium text-chat-foreground">
          {name}
        </span>
        {dirPrefix && (
          <span className="min-w-0 flex-1 truncate text-right font-mono text-2xs text-chat-foreground-faint/70">
            {dirPrefix}
          </span>
        )}
        {!dirPrefix && <span className="flex-1" />}
        <DiffLineCounts added={file.added} removed={file.removed} />
      </Collapsible.Trigger>

      {hasLines && (
        <Collapsible.Content className="shumi-collapsible mt-1 mb-1.5 flex flex-col gap-1.5 pl-4">
          {file.patches.map((patch, idx) =>
            patch.lines.length > 0 ? (
              <div key={`${patch.path}-${idx}`} className="relative">
                <EditFileLines file={patch} />
                <CopyButton
                  text={patchTextFromFile(patch)}
                  label="Copy diff"
                  className="absolute top-1.5 right-1.5 bg-chat-code-surface/90"
                />
              </div>
            ) : null
          )}
        </Collapsible.Content>
      )}
    </Collapsible.Root>
  )
}

export const TurnDiffRollup = memo(function TurnDiffRollup({
  files,
  totalAdded,
  totalRemoved
}: {
  files: readonly TurnDiffFileSummary[]
  totalAdded: number
  totalRemoved: number
}) {
  const [showAll, setShowAll] = useState(false)
  if (files.length === 0) return null

  const visible = showAll ? files : files.slice(0, TURN_DIFF_FILE_LIMIT)
  const remaining = files.length - visible.length

  return (
    <div
      data-turn-diff-rollup
      className="rounded-lg border border-[var(--chat-code-border)] bg-chat-code-surface/40 p-2 text-xs text-chat-foreground-faint"
    >
      <div className="flex items-center gap-2 px-1.5 pb-1">
        <span className="font-medium text-chat-foreground/90">
          {files.length === 1 ? '1 changed file' : `${files.length} changed files`}
        </span>
        <DiffLineCounts added={totalAdded} removed={totalRemoved} />
      </div>
      <div className="flex flex-col gap-0.5">
        {visible.map((file) => (
          <TurnDiffFileRow key={file.path} file={file} />
        ))}
        {remaining > 0 && (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="mt-0.5 w-fit rounded-md px-2 py-1 text-2xs text-chat-foreground-faint hover:bg-accent/50 hover:text-foreground"
          >
            Show {remaining} more
          </button>
        )}
      </div>
    </div>
  )
})
