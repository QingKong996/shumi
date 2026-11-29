import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Folder, Loader2, RotateCcw, Wrench } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { ShumiPromptResponse } from '../../../shared/agent/events'
import type {
  AgentChatController,
  ChatEntry,
  ChatMessageEntry,
  ChatToolEntry,
  WorkerChat
} from '@/hooks/use-agent-chat'
import type { ProjectItem, WorkerItem, WorkspaceItem } from '@/lib/projects'
import { cn } from '@/lib/utils'
import ChatComposer from './chat-composer'
import PromptRequestCard from './prompt-request-card'

type WorkspacePageProps = {
  project: ProjectItem | null
  workspace: WorkspaceItem | null
  activeWorker: WorkerItem | null
  agentChat: AgentChatController
  onOptionsChange: (options: { model: string; effort: string | null }) => Promise<boolean>
}

const INITIAL_VISIBLE_ENTRIES = 40
const VISIBLE_ENTRIES_STEP = 40

const EMPTY_CHAT: WorkerChat = {
  entries: [],
  status: 'idle',
  requests: [],
  usage: {},
  ended: false,
  linked: false,
  importError: null
}

function WorkspacePage({
  project,
  workspace,
  activeWorker,
  agentChat,
  onOptionsChange
}: WorkspacePageProps): React.JSX.Element {
  const { t } = useTranslation()
  const messagesRef = useRef<HTMLDivElement>(null)
  const topSentinelRef = useRef<HTMLDivElement>(null)
  const pendingScrollAdjustRef = useRef<number | null>(null)
  const lastScrollKeyRef = useRef<string | null>(null)
  const [visibleState, setVisibleState] = useState<{ workerId: string | null; count: number }>({
    workerId: null,
    count: INITIAL_VISIBLE_ENTRIES
  })
  const [isUpdatingOptions, setIsUpdatingOptions] = useState(false)

  const activeWorkerId = activeWorker?.id ?? null
  const chat = activeWorker ? (agentChat.chats[activeWorker.id] ?? EMPTY_CHAT) : EMPTY_CHAT
  const pendingRequest = chat.requests[0] ?? null
  const isLoadingHistory = chat.status === 'starting' && chat.entries.length === 0
  const isBusy = chat.status === 'starting' || chat.status === 'stopping' || isLoadingHistory
  const isEnded = chat.ended
  const hasImportError = Boolean(chat.importError && !chat.linked)
  const isSessionUnlinked = Boolean(
    (activeWorker?.imported || activeWorker?.sourceSessionId) &&
    !chat.linked &&
    !isEnded &&
    !isLoadingHistory
  )
  const isSyncingSession = Boolean(
    (activeWorker?.imported || activeWorker?.sourceSessionId) &&
    !chat.linked &&
    !isEnded &&
    !hasImportError
  )
  const isComposerDisabled =
    isEnded || hasImportError || (isSessionUnlinked && !activeWorker?.sourceSessionId)
  const isSendLocked = isBusy || isSyncingSession || isUpdatingOptions
  const canRetryImport = Boolean(
    activeWorker?.sourceSessionId && project && !isBusy && !isEnded && !chat.linked
  )

  const visibleCount =
    visibleState.workerId === activeWorkerId ? visibleState.count : INITIAL_VISIBLE_ENTRIES
  const hiddenCount = Math.max(0, chat.entries.length - visibleCount)
  const visibleEntries = hiddenCount > 0 ? chat.entries.slice(hiddenCount) : chat.entries
  const lastEntry = chat.entries.at(-1)
  const lastEntryKey = lastEntry
    ? `${activeWorkerId ?? ''}:${lastEntry.kind}:${lastEntry.id}:${lastEntry.kind === 'message' ? `${lastEntry.text.length}:${lastEntry.reasoning.length}` : lastEntry.kind === 'tool' ? `${lastEntry.status}:${lastEntry.output.length}` : lastEntry.text.length}`
    : `${activeWorkerId ?? ''}:empty`

  useLayoutEffect(() => {
    const container = messagesRef.current

    if (!container) {
      return
    }

    if (pendingScrollAdjustRef.current !== null) {
      const previousHeight = pendingScrollAdjustRef.current
      pendingScrollAdjustRef.current = null
      container.scrollTop += container.scrollHeight - previousHeight
      return
    }

    if (lastScrollKeyRef.current !== lastEntryKey) {
      lastScrollKeyRef.current = lastEntryKey
      container.scrollTop = container.scrollHeight
    }
  }, [lastEntryKey, visibleEntries.length])

  useEffect(() => {
    const container = messagesRef.current
    const sentinel = topSentinelRef.current

    if (!container || !sentinel || hiddenCount === 0) {
      return
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) {
          return
        }

        pendingScrollAdjustRef.current = container.scrollHeight
        setVisibleState((current) => ({
          workerId: activeWorkerId,
          count:
            (current.workerId === activeWorkerId ? current.count : INITIAL_VISIBLE_ENTRIES) +
            VISIBLE_ENTRIES_STEP
        }))
      },
      { root: container, rootMargin: '160px 0px 0px 0px' }
    )

    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [activeWorkerId, hiddenCount])

  const retryImport = (): void => {
    if (!activeWorker?.sourceSessionId || !project || isBusy || isEnded) {
      return
    }

    void agentChat.importSession(
      activeWorker.id,
      activeWorker.harness,
      activeWorker.sourceSessionCwd ?? project.folderPath,
      activeWorker.sourceSessionId,
      activeWorker.model,
      activeWorker.effort
    )
  }

  const handleOptionsChange = async (options: {
    model: string
    effort: string | null
  }): Promise<boolean> => {
    setIsUpdatingOptions(true)

    try {
      return await onOptionsChange(options)
    } finally {
      setIsUpdatingOptions(false)
    }
  }

  const sendMessage = (text: string): void => {
    if (!activeWorker || !project || isComposerDisabled || isSendLocked) {
      return
    }

    void agentChat.send(
      activeWorker.id,
      activeWorker.harness,
      project.folderPath,
      text,
      activeWorker.model,
      activeWorker.effort
    )
  }

  const submitRequest = (response: ShumiPromptResponse): void => {
    if (!activeWorker || !pendingRequest) {
      return
    }

    void agentChat.respond(activeWorker.id, pendingRequest.requestId, response)
  }

  if (!workspace) {
    return (
      <section className="flex h-full min-w-0 items-center justify-center bg-background text-muted-foreground">
        <div className="flex flex-col items-center gap-2">
          <Folder className="size-7" strokeWidth={1.5} />
          <p className="text-sm">{t('workspace.noneSelected')}</p>
        </div>
      </section>
    )
  }

  return (
    <section className="flex h-full min-w-0 flex-col bg-background">
      {activeWorker ? (
        <>
          <div ref={messagesRef} className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex w-full max-w-[660px] flex-col gap-5 px-5 pb-6 pt-6">
              {isLoadingHistory && (
                <div className="flex items-center justify-center gap-2 py-24 text-sm text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} />
                  <span>{t('chat.loadingHistory')}</span>
                </div>
              )}

              {!isLoadingHistory && hasImportError && chat.entries.length === 0 && (
                <div className="flex flex-col items-center gap-3 py-24 text-center">
                  <p className="max-w-xl text-sm text-danger">
                    {formatImportError(chat.importError, t)}
                  </p>
                  {canRetryImport && (
                    <button
                      type="button"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-sm text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={retryImport}
                    >
                      <RotateCcw className="size-3.5 shrink-0" strokeWidth={1.75} />
                      <span>{t('chat.retry')}</span>
                    </button>
                  )}
                </div>
              )}

              {!isLoadingHistory &&
                !hasImportError &&
                !isSyncingSession &&
                chat.entries.length === 0 &&
                isSessionUnlinked && (
                  <div className="flex flex-col items-center gap-3 py-24 text-center">
                    <p className="text-sm text-muted-foreground">{t('chat.sessionNotLinked')}</p>
                    {canRetryImport && (
                      <button
                        type="button"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-sm text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        onClick={retryImport}
                      >
                        <RotateCcw className="size-3.5 shrink-0" strokeWidth={1.75} />
                        <span>{t('chat.retry')}</span>
                      </button>
                    )}
                  </div>
                )}

              {hiddenCount > 0 && <div ref={topSentinelRef} className="h-1 shrink-0" />}

              {visibleEntries.map((entry) => (
                <ChatEntryView key={`${entry.kind}:${entry.id}`} entry={entry} />
              ))}
            </div>
          </div>

          <div className="shrink-0 px-5 pb-4">
            <div className="mx-auto w-full max-w-[660px] space-y-2">
              {!isLoadingHistory && hasImportError && chat.entries.length > 0 && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5">
                  <p className="min-w-0 flex-1 text-xs text-danger">
                    {formatImportError(chat.importError, t)}
                  </p>
                  {canRetryImport && (
                    <button
                      type="button"
                      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={retryImport}
                    >
                      <RotateCcw className="size-3 shrink-0" strokeWidth={1.75} />
                      <span>{t('chat.retry')}</span>
                    </button>
                  )}
                </div>
              )}

              {pendingRequest && (
                <PromptRequestCard
                  key={pendingRequest.requestId}
                  request={pendingRequest}
                  onSubmit={submitRequest}
                  onCancel={() => submitRequest({ answers: [], cancelled: true })}
                />
              )}

              <ChatComposer
                key={activeWorker.id}
                harness={activeWorker.harness}
                model={activeWorker.model}
                effort={activeWorker.effort}
                placeholder={t(
                  isEnded
                    ? 'chat.sessionEnded'
                    : hasImportError
                      ? 'chat.importFailed'
                      : isComposerDisabled
                        ? 'chat.sessionNotLinked'
                        : 'chat.placeholder'
                )}
                disabled={isComposerDisabled}
                sendLocked={isSendLocked}
                running={chat.status === 'running'}
                onOptionsChange={handleOptionsChange}
                onSend={sendMessage}
                onStop={() => void agentChat.cancel(activeWorker.id)}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-center">
            <Wrench className="size-7 text-muted-foreground" strokeWidth={1.5} />
            <p className="text-sm text-muted-foreground">{t('worker.empty')}</p>
          </div>
        </div>
      )}
    </section>
  )
}

function ChatEntryView({ entry }: { entry: ChatEntry }): React.JSX.Element {
  if (entry.kind === 'notice') {
    return (
      <div className="flex justify-center">
        <p
          className={cn(
            'max-w-xl text-center text-xs',
            entry.level === 'error'
              ? 'text-danger'
              : entry.level === 'warning'
                ? 'text-warning'
                : 'text-muted-foreground'
          )}
        >
          {entry.text}
        </p>
      </div>
    )
  }

  if (entry.kind === 'tool') {
    return <ToolEntry entry={entry} />
  }

  return <MessageEntry entry={entry} />
}

function MessageEntry({ entry }: { entry: ChatMessageEntry }): React.JSX.Element {
  const { t } = useTranslation()

  if (entry.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-message bg-accent px-3.5 py-2 text-sm leading-6 text-foreground">
          <p className="whitespace-pre-wrap break-words">{entry.text}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-w-0">
      {entry.reasoning && (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
            <ChevronRight
              className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
              strokeWidth={1.75}
            />
            <span>{t('chat.reasoningProcess')}</span>
          </summary>
          <p className="mb-2 ml-4 mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">
            {entry.reasoning}
          </p>
        </details>
      )}

      <div className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
        {entry.text}
        {entry.streaming && (
          <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-foreground/60 align-middle" />
        )}
      </div>
    </div>
  )
}

function ToolEntry({ entry }: { entry: ChatToolEntry }): React.JSX.Element {
  const { t } = useTranslation()
  const hasDetails = entry.input !== null || entry.output.length > 0

  return (
    <details className="group -mx-2">
      <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground">
        <ChevronRight
          className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        <span
          className={cn(
            'text-xs',
            entry.status === 'failed'
              ? 'text-danger'
              : entry.status === 'running'
                ? 'text-warning'
                : 'text-muted-foreground'
          )}
        >
          {t(toolStatusLabelKey(entry.status))}
        </span>
      </summary>

      {hasDetails && (
        <div className="ml-4 space-y-2 border-l border-border py-1 pl-3">
          {entry.input !== null && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">
                {t('chat.toolInput')}
              </p>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2 font-mono text-xs leading-5 text-muted-foreground">
                {formatValue(entry.input)}
              </pre>
            </div>
          )}

          {entry.output && (
            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">
                {t('chat.toolOutput')}
              </p>
              <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2 font-mono text-xs leading-5 text-muted-foreground">
                {entry.output}
              </pre>
            </div>
          )}
        </div>
      )}
    </details>
  )
}

type ToolStatusLabelKey =
  | 'chat.toolStatus.running'
  | 'chat.toolStatus.completed'
  | 'chat.toolStatus.failed'
  | 'chat.toolStatus.cancelled'

function toolStatusLabelKey(status: ChatToolEntry['status']): ToolStatusLabelKey {
  if (status === 'running') {
    return 'chat.toolStatus.running'
  }

  if (status === 'failed') {
    return 'chat.toolStatus.failed'
  }

  if (status === 'cancelled') {
    return 'chat.toolStatus.cancelled'
  }

  return 'chat.toolStatus.completed'
}

type ImportErrorKey =
  | 'chat.importFailed'
  | 'chat.importErrors.activeWriter'
  | 'chat.importErrors.notFound'
  | 'chat.importErrors.timeout'
  | 'chat.importErrors.cliNotFound'

function formatImportError(error: string | null, t: (key: ImportErrorKey) => string): string {
  if (!error) {
    return t('chat.importFailed')
  }

  if (/already has an active writer/i.test(error)) {
    return t('chat.importErrors.activeWriter')
  }

  if (/was not found on this machine/i.test(error)) {
    return t('chat.importErrors.cliNotFound')
  }

  if (/did not answer .* within|timed?\s*out/i.test(error)) {
    return t('chat.importErrors.timeout')
  }

  if (/not found|does not exist|no such file|ENOENT/i.test(error)) {
    return t('chat.importErrors.notFound')
  }

  return error
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

export default WorkspacePage
