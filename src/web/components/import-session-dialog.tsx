import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  X
} from 'lucide-react'
import { Dialog } from 'radix-ui'

import type { HarnessSnapshot, SessionSummary } from '@core/protocol'
import { HarnessIcon } from '@/components/harness-icon'
import { useShumiClient } from '@/context/shumi-client-context'
import { basenamePath, cn, formatRelativeTime, normalizePathKey } from '@/lib/utils'

type ImportSessionDialogProps = {
  open: boolean
  initialHarness: string | null
  initialCwd: string | null
  harnesses: HarnessSnapshot[]
  trackedKeys: Set<string>
  onOpenChange: (open: boolean) => void
  onImport: (summary: SessionSummary, openAfterImport: boolean) => Promise<void>
}

type ProjectSessionGroup = {
  key: string
  cwd: string
  name: string
  latestUpdatedAt: number
  sessions: SessionSummary[]
}

type HarnessSessionGroup = {
  id: string
  key: string
  name: string
  available: boolean
  latestUpdatedAt: number
  sessionCount: number
  projects: ProjectSessionGroup[]
}

export function ImportSessionDialog({
  open,
  initialHarness,
  initialCwd,
  harnesses,
  trackedKeys,
  onOpenChange,
  onImport
}: ImportSessionDialogProps) {
  const client = useShumiClient()
  const [scope, setScope] = useState<{ harness: string | null; cwd: string | null }>({
    harness: initialHarness,
    cwd: initialCwd
  })
  const [query, setQuery] = useState('')
  const [discovered, setDiscovered] = useState<SessionSummary[]>([])
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const harnessMetaById = useMemo(() => new Map(harnesses.map((h) => [h.id, h])), [harnesses])

  const sync = useCallback(
    async (nextScope: { harness: string | null; cwd: string | null }) => {
      setLoading(true)
      setError(null)
      try {
        const list = await client.discoverSessions({
          ...(nextScope.harness ? { harness: nextScope.harness } : {}),
          ...(nextScope.cwd ? { cwd: nextScope.cwd } : {})
        })
        setDiscovered(list)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
        setDiscovered([])
      } finally {
        setLoading(false)
      }
    },
    [client]
  )

  useEffect(() => {
    if (!open) return
    const nextScope = { harness: initialHarness, cwd: initialCwd }
    setScope(nextScope)
    setQuery('')
    setCollapsedKeys(new Set())
    void sync(nextScope)
  }, [open, initialHarness, initialCwd, sync])

  const trimmedQuery = query.trim().toLowerCase()

  const filtered = useMemo(() => {
    if (!trimmedQuery) return discovered
    return discovered.filter((s) => {
      const harnessName = harnessMetaById.get(s.harness)?.name ?? s.harness
      return (
        harnessName.toLowerCase().includes(trimmedQuery) ||
        s.harness.toLowerCase().includes(trimmedQuery) ||
        s.title.toLowerCase().includes(trimmedQuery) ||
        s.cwd.toLowerCase().includes(trimmedQuery) ||
        basenamePath(s.cwd).toLowerCase().includes(trimmedQuery) ||
        s.preview.toLowerCase().includes(trimmedQuery)
      )
    })
  }, [discovered, trimmedQuery, harnessMetaById])

  const harnessGroups = useMemo<HarnessSessionGroup[]>(() => {
    const byHarness = new Map<string, SessionSummary[]>()
    for (const session of filtered) {
      const list = byHarness.get(session.harness)
      if (list) {
        list.push(session)
      } else {
        byHarness.set(session.harness, [session])
      }
    }

    const preferredCwdKey = initialCwd ? normalizePathKey(initialCwd) : null
    const groups: HarnessSessionGroup[] = []

    for (const [harnessId, sessions] of byHarness.entries()) {
      const byProject = new Map<string, ProjectSessionGroup>()
      let harnessLatest = 0

      for (const session of sessions) {
        harnessLatest = Math.max(harnessLatest, session.updatedAt)
        const trimmedCwd = session.cwd.trim()
        const cwdKey = trimmedCwd ? normalizePathKey(trimmedCwd) : '__unknown__'
        const projectKey = `project:${harnessId}:${cwdKey}`
        const existing = byProject.get(projectKey)
        if (existing) {
          existing.sessions.push(session)
          existing.latestUpdatedAt = Math.max(existing.latestUpdatedAt, session.updatedAt)
        } else {
          byProject.set(projectKey, {
            key: projectKey,
            cwd: trimmedCwd,
            name: trimmedCwd ? basenamePath(trimmedCwd) : 'Other',
            latestUpdatedAt: session.updatedAt,
            sessions: [session]
          })
        }
      }

      const projects = [...byProject.values()]
      for (const project of projects) {
        project.sessions.sort((left, right) => right.updatedAt - left.updatedAt)
      }
      projects.sort((left, right) => {
        if (preferredCwdKey) {
          const leftKey = left.cwd ? normalizePathKey(left.cwd) : ''
          const rightKey = right.cwd ? normalizePathKey(right.cwd) : ''
          if (leftKey === preferredCwdKey && rightKey !== preferredCwdKey) return -1
          if (rightKey === preferredCwdKey && leftKey !== preferredCwdKey) return 1
        }
        if (right.latestUpdatedAt !== left.latestUpdatedAt) {
          return right.latestUpdatedAt - left.latestUpdatedAt
        }
        return left.name.localeCompare(right.name)
      })

      const meta = harnessMetaById.get(harnessId)
      groups.push({
        id: harnessId,
        key: `harness:${harnessId}`,
        name: meta?.name ?? harnessId,
        available: meta?.available ?? true,
        latestUpdatedAt: harnessLatest,
        sessionCount: sessions.length,
        projects
      })
    }

    return groups.sort((left, right) => {
      if (initialHarness) {
        if (left.id === initialHarness && right.id !== initialHarness) return -1
        if (right.id === initialHarness && left.id !== initialHarness) return 1
      }
      if (right.latestUpdatedAt !== left.latestUpdatedAt) {
        return right.latestUpdatedAt - left.latestUpdatedAt
      }
      return left.name.localeCompare(right.name)
    })
  }, [filtered, harnessMetaById, initialHarness, initialCwd])

  const allCollapsibleKeys = useMemo(() => {
    const keys: string[] = []
    for (const h of harnessGroups) {
      keys.push(h.key)
      for (const p of h.projects) {
        keys.push(p.key)
      }
    }
    return keys
  }, [harnessGroups])

  const allCollapsed =
    allCollapsibleKeys.length > 0 && allCollapsibleKeys.every((key) => collapsedKeys.has(key))

  const toggleGroup = (groupKey: string): void => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) {
        next.delete(groupKey)
      } else {
        next.add(groupKey)
      }
      return next
    })
  }

  const toggleAllGroups = (): void => {
    setCollapsedKeys(allCollapsed ? new Set() : new Set(allCollapsibleKeys))
  }

  const handleImport = async (summary: SessionSummary, openAfter: boolean): Promise<void> => {
    const key = `${summary.harness}:${summary.nativeSessionId}`
    setBusyKey(key)
    try {
      await onImport(summary, openAfter)
      if (openAfter) {
        onOpenChange(false)
      }
    } finally {
      setBusyKey(null)
    }
  }

  const hasInitialScope = Boolean(initialHarness || initialCwd)
  const isScoped = Boolean(scope.harness || scope.cwd)
  const initialScopeLabel = initialCwd
    ? basenamePath(initialCwd)
    : initialHarness
      ? (harnessMetaById.get(initialHarness)?.name ?? initialHarness)
      : ''

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[82vh] w-[min(92vw,580px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[var(--shadow-floating)]">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <Dialog.Title className="text-[13px] font-semibold">Import sessions</Dialog.Title>
            <div className="flex items-center gap-1">
              {allCollapsibleKeys.length > 1 && !trimmedQuery && (
                <button
                  type="button"
                  onClick={toggleAllGroups}
                  title={allCollapsed ? 'Expand all' : 'Collapse all'}
                  aria-label={allCollapsed ? 'Expand all' : 'Collapse all'}
                  className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {allCollapsed ? (
                    <ChevronsUpDown className="size-3.5" />
                  ) : (
                    <ChevronsDownUp className="size-3.5" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => void sync(scope)}
                disabled={loading}
                title="Sync"
                aria-label="Sync"
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
              </button>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close"
                  className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </Dialog.Close>
            </div>
          </div>

          <div className="flex flex-col gap-2 border-b border-border px-4 py-2.5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter..."
                  className="h-8 w-full rounded-md border border-border bg-background pr-2.5 pl-8 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring"
                />
              </div>

              {hasInitialScope && (
                <div className="flex shrink-0 items-center rounded-md border border-border bg-muted p-0.5 text-2xs">
                  <button
                    type="button"
                    onClick={() => {
                      const next = { harness: initialHarness, cwd: initialCwd }
                      setScope(next)
                      setCollapsedKeys(new Set())
                      void sync(next)
                    }}
                    className={cn(
                      'rounded px-2 py-1 transition-colors',
                      isScoped
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {initialScopeLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = { harness: null, cwd: null }
                      setScope(next)
                      setCollapsedKeys(new Set())
                      void sync(next)
                    }}
                    className={cn(
                      'rounded px-2 py-1 transition-colors',
                      !isScoped
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    All
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {error && (
              <div className="mx-2 mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                {error}
              </div>
            )}

            {loading ? (
              <div className="flex items-center justify-center py-10 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
              </div>
            ) : harnessGroups.length === 0 ? (
              <div className="py-10 text-center text-xs text-muted-foreground">No sessions</div>
            ) : (
              <div className="flex flex-col gap-2">
                {harnessGroups.map((harnessGroup) => {
                  const harnessCollapsed = !trimmedQuery && collapsedKeys.has(harnessGroup.key)

                  return (
                    <section
                      key={harnessGroup.key}
                      data-import-harness-group={harnessGroup.id}
                      className="flex flex-col"
                    >
                      <button
                        type="button"
                        onClick={() => toggleGroup(harnessGroup.key)}
                        aria-label={
                          harnessCollapsed
                            ? `Expand ${harnessGroup.name}`
                            : `Collapse ${harnessGroup.name}`
                        }
                        aria-expanded={!harnessCollapsed}
                        className="flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left transition-colors hover:bg-accent/60"
                      >
                        {harnessCollapsed ? (
                          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <HarnessIcon
                          harnessId={harnessGroup.id}
                          active={harnessGroup.available}
                          className={cn('size-4', !harnessGroup.available && 'opacity-45')}
                        />
                        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                          {harnessGroup.name}
                        </span>
                        <span className="shrink-0 font-mono text-3xs text-muted-foreground/80">
                          {harnessGroup.sessionCount}
                        </span>
                      </button>

                      {!harnessCollapsed && (
                        <div className="mt-0.5 ml-2.5 flex flex-col gap-1 border-l border-border pl-2">
                          {harnessGroup.projects.map((group) => {
                            const collapsed = !trimmedQuery && collapsedKeys.has(group.key)

                            return (
                              <section
                                key={group.key}
                                data-import-project-group={group.cwd}
                                className="flex flex-col"
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleGroup(group.key)}
                                  aria-label={
                                    collapsed ? `Expand ${group.name}` : `Collapse ${group.name}`
                                  }
                                  aria-expanded={!collapsed}
                                  title={group.cwd || group.name}
                                  className="flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left transition-colors hover:bg-accent/60"
                                >
                                  {collapsed ? (
                                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                                  ) : (
                                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                                  )}
                                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                                  <span className="shrink-0 text-xs font-medium text-foreground">
                                    {group.name}
                                  </span>
                                  {group.cwd && (
                                    <span className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground/75">
                                      {group.cwd}
                                    </span>
                                  )}
                                  <span className="shrink-0 font-mono text-3xs text-muted-foreground/80">
                                    {group.sessions.length}
                                  </span>
                                </button>

                                {!collapsed && (
                                  <div className="mt-0.5 ml-3 flex flex-col gap-0.5 border-l border-border pl-2">
                                    {group.sessions.map((session) => {
                                      const key = `${session.harness}:${session.nativeSessionId}`
                                      const isTracked = trackedKeys.has(key)
                                      const isBusy = busyKey === key
                                      const showPreview =
                                        Boolean(session.preview) &&
                                        session.preview !== session.title

                                      return (
                                        <div
                                          key={key}
                                          className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/70"
                                        >
                                          <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleImport(session, true)}
                                            className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                                          >
                                            <div className="flex items-center gap-2">
                                              <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                                                {session.title}
                                              </span>
                                              {session.updatedAt > 0 && (
                                                <span className="shrink-0 text-2xs text-muted-foreground">
                                                  {formatRelativeTime(session.updatedAt)}
                                                </span>
                                              )}
                                            </div>
                                            {showPreview && (
                                              <span className="truncate text-2xs text-muted-foreground">
                                                {session.preview}
                                              </span>
                                            )}
                                          </button>

                                          <button
                                            type="button"
                                            disabled={isBusy || isTracked}
                                            onClick={() => void handleImport(session, false)}
                                            aria-label={
                                              isTracked
                                                ? `Added ${session.title}`
                                                : `Add ${session.title}`
                                            }
                                            className={cn(
                                              'flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-2xs font-medium transition-colors',
                                              isTracked
                                                ? 'border-transparent text-muted-foreground'
                                                : 'border-border bg-background text-foreground hover:bg-accent'
                                            )}
                                          >
                                            {isBusy ? (
                                              <Loader2 className="size-3 animate-spin" />
                                            ) : isTracked ? (
                                              <>
                                                <Check className="size-3 text-status-success" />
                                                <span>Added</span>
                                              </>
                                            ) : (
                                              <>
                                                <Plus className="size-3" />
                                                <span>Add</span>
                                              </>
                                            )}
                                          </button>
                                        </div>
                                      )
                                    })}
                                  </div>
                                )}
                              </section>
                            )
                          })}
                        </div>
                      )}
                    </section>
                  )
                })}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
