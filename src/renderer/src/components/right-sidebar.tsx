import { useCallback, useEffect, useRef, useState } from 'react'
import { Codex, Pi } from '@lobehub/icons'
import { Loader2, MessageSquare, PanelRightClose, RefreshCw } from 'lucide-react'
import { Tabs } from 'radix-ui'
import { useTranslation } from 'react-i18next'

import type { AgentSessionSummary } from '../../../shared/agent/api'
import type { HarnessId } from '../../../shared/harness'
import type { WorkerItem } from '@/lib/projects'
import { loadCachedSessionList, saveCachedSessionList } from '@/lib/session-cache'
import type { RightSidebarTab } from '@/lib/ui-state'
import { cn } from '@/lib/utils'

type RightSidebarProps = {
  activeTab: RightSidebarTab
  projectFolderPath: string | null
  activeWorker: WorkerItem | null
  onTabChange: (tab: RightSidebarTab) => void
  onSelectSession: (session: AgentSessionSummary) => void
  onCollapse: () => void
}

function RightSidebar({
  activeTab,
  projectFolderPath,
  activeWorker,
  onTabChange,
  onSelectSession,
  onCollapse
}: RightSidebarProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const [sessionState, setSessionState] = useState<{
    cwd: string | null
    sessions: AgentSessionSummary[]
    loading: boolean
    error: boolean
  }>(() => {
    const cached = projectFolderPath ? loadCachedSessionList(projectFolderPath) : null

    return {
      cwd: cached ? projectFolderPath : null,
      sessions: cached ?? [],
      loading: Boolean(projectFolderPath),
      error: false
    }
  })
  const activeRequestRef = useRef<{ id: string; cwd: string } | null>(null)

  const fetchSessions = useCallback((cwd: string): void => {
    const requestId = crypto.randomUUID()
    activeRequestRef.current = { id: requestId, cwd }

    window.api.agent
      .listSessions({ requestId, cwd })
      .then((nextSessions) => {
        saveCachedSessionList(cwd, nextSessions)

        if (activeRequestRef.current?.id === requestId) {
          setSessionState({ cwd, sessions: nextSessions, loading: false, error: false })
        }
      })
      .catch(() => {
        if (activeRequestRef.current?.id === requestId) {
          setSessionState((current) => {
            const fallback =
              current.cwd === cwd ? current.sessions : (loadCachedSessionList(cwd) ?? [])

            return {
              cwd,
              sessions: fallback,
              loading: false,
              error: true
            }
          })
        }
      })
  }, [])

  useEffect(() => {
    return window.api.agent.onSessionsUpdated((event) => {
      const active = activeRequestRef.current

      if (!active || event.requestId !== active.id || event.cwd !== active.cwd) {
        return
      }

      setSessionState((current) => {
        const base =
          current.cwd === event.cwd ? current.sessions : (loadCachedSessionList(event.cwd) ?? [])
        const merged = mergeSessionSummaries(base, event.sessions)

        saveCachedSessionList(event.cwd, merged)
        return { cwd: event.cwd, sessions: merged, loading: true, error: false }
      })
    })
  }, [])

  const refreshSessions = (cwd: string): void => {
    setSessionState((current) => ({
      cwd,
      sessions: current.cwd === cwd ? current.sessions : (loadCachedSessionList(cwd) ?? []),
      loading: true,
      error: false
    }))
    fetchSessions(cwd)
  }

  useEffect(() => {
    if (!projectFolderPath) {
      activeRequestRef.current = null
      return
    }

    fetchSessions(projectFolderPath)

    return () => {
      activeRequestRef.current = null
    }
  }, [fetchSessions, projectFolderPath])

  const isStaleCwd = sessionState.cwd !== projectFolderPath
  const cachedSessions =
    isStaleCwd && projectFolderPath ? loadCachedSessionList(projectFolderPath) : null
  const sessions = isStaleCwd ? (cachedSessions ?? []) : sessionState.sessions
  const isLoading = Boolean(projectFolderPath) && (isStaleCwd || sessionState.loading)
  const hasError = !isStaleCwd && sessionState.error && sessions.length === 0
  const locale = i18n.resolvedLanguage ?? i18n.language

  return (
    <aside className="flex h-full w-full flex-col border-l border-sidebar-border bg-sidebar text-sidebar-foreground">
      <Tabs.Root
        value={activeTab}
        onValueChange={(value) => onTabChange(value as RightSidebarTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="flex h-12 shrink-0 items-center gap-1 border-b border-sidebar-border px-2">
          <Tabs.List
            aria-label={t('rightSidebar.tabsLabel')}
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          >
            <Tabs.Trigger
              value="sessions"
              className="inline-flex h-8 max-w-full shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-2.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring data-[state=active]:border-border data-[state=active]:bg-surface data-[state=active]:text-foreground"
            >
              <MessageSquare className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span className="truncate">{t('rightSidebar.tabs.sessions')}</span>
            </Tabs.Trigger>
          </Tabs.List>

          <div className="flex shrink-0 items-center gap-0.5">
            {activeTab === 'sessions' && (
              <button
                type="button"
                aria-label={t('rightSidebar.refreshSessions')}
                title={t('rightSidebar.refreshSessions')}
                disabled={!projectFolderPath || isLoading}
                className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                onClick={() => {
                  if (projectFolderPath) {
                    refreshSessions(projectFolderPath)
                  }
                }}
              >
                <RefreshCw
                  className={cn('size-3.5', isLoading && 'animate-spin')}
                  strokeWidth={1.75}
                />
              </button>
            )}

            <button
              type="button"
              aria-label={t('rightSidebar.close')}
              title={t('rightSidebar.close')}
              className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={onCollapse}
            >
              <PanelRightClose className="size-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        <Tabs.Content value="sessions" className="min-h-0 flex-1 overflow-y-auto p-2 outline-none">
          {!projectFolderPath && (
            <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
              {t('workspace.noneSelected')}
            </div>
          )}

          {projectFolderPath && isLoading && sessions.length === 0 && (
            <div className="flex h-24 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} />
              <span>{t('worker.loadingSessions')}</span>
            </div>
          )}

          {projectFolderPath && !isLoading && hasError && (
            <div className="flex h-24 items-center justify-center px-4 text-center text-xs text-danger">
              {t('worker.sessionsError')}
            </div>
          )}

          {projectFolderPath && !isLoading && !hasError && sessions.length === 0 && (
            <div className="flex h-24 items-center justify-center px-4 text-center text-xs text-muted-foreground">
              {t('worker.noSessions')}
            </div>
          )}

          {projectFolderPath && sessions.length > 0 && (
            <div className="space-y-1">
              {sessions.map((session) => {
                const isActive =
                  activeWorker?.harness === session.harness &&
                  activeWorker?.sourceSessionId === session.id
                const updatedLabel = formatSessionTime(session.updatedAt, locale)
                const secondaryText =
                  session.preview && session.preview !== session.title
                    ? session.preview
                    : session.model

                return (
                  <button
                    key={`${session.harness}:${session.id}`}
                    type="button"
                    aria-current={isActive ? 'true' : undefined}
                    className={cn(
                      'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                      isActive
                        ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                        : 'hover:bg-sidebar-accent/50'
                    )}
                    onClick={() => onSelectSession(session)}
                  >
                    <span
                      className={cn(
                        'mt-0.5 shrink-0',
                        isActive ? 'text-foreground' : 'text-muted-foreground'
                      )}
                    >
                      <SessionHarnessGlyph harness={session.harness} />
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                          {session.title}
                        </span>
                        {updatedLabel && (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {updatedLabel}
                          </span>
                        )}
                      </span>

                      {secondaryText && (
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {secondaryText}
                        </span>
                      )}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  )
}

function mergeSessionSummaries(
  existing: AgentSessionSummary[],
  incoming: AgentSessionSummary[]
): AgentSessionSummary[] {
  const byKey = new Map<string, AgentSessionSummary>()

  for (const session of existing) {
    byKey.set(`${session.harness}:${session.id}`, session)
  }

  for (const session of incoming) {
    byKey.set(`${session.harness}:${session.id}`, session)
  }

  return [...byKey.values()].sort((left, right) => right.updatedAt - left.updatedAt)
}

function SessionHarnessGlyph({ harness }: { harness: HarnessId }): React.JSX.Element {
  const Icon = harness === 'pi' ? Pi : Codex

  return <Icon size={15} aria-hidden="true" />
}

function formatSessionTime(timestamp: number, locale: string): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return ''
  }

  const diffSeconds = Math.round((timestamp - Date.now()) / 1000)
  const absSeconds = Math.abs(diffSeconds)

  if (absSeconds < 60) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' }).format(
      0,
      'second'
    )
  }

  if (absSeconds < 3600) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' }).format(
      Math.round(diffSeconds / 60),
      'minute'
    )
  }

  if (absSeconds < 86400) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' }).format(
      Math.round(diffSeconds / 3600),
      'hour'
    )
  }

  if (absSeconds < 86400 * 7) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' }).format(
      Math.round(diffSeconds / 86400),
      'day'
    )
  }

  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(timestamp)
}

export default RightSidebar
