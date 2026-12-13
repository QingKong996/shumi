import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Download, Folder, Plus, Square, X } from 'lucide-react'

import type { HarnessSnapshot, SessionSummary } from '@core/protocol'
import { HarnessIcon } from '@/components/harness-icon'
import { loadCollapsedDirs, saveCollapsedDirs } from '@/lib/storage'
import { basenamePath, cn, formatRelativeTime, normalizePathKey } from '@/lib/utils'

type SidebarProps = {
  harnesses: HarnessSnapshot[]
  selectedHarnessId: string
  projectsByHarness: Map<string, string[]>
  selectedDir: string | null
  onSelectHarness: (harnessId: string) => void
  onSelectProject: (harnessId: string, dir: string) => void
  onOpenNewSessionDialog: () => void
  onOpenImportDialog: () => void
  allSessions: SessionSummary[]
  activeSessionId: string | null
  activeNativeSessionId: string | null
  activeHasPendingRequest: boolean
  onSelectSession: (summary: SessionSummary) => void
  onStopSession: (sessionId: string) => void
  onRemoveSession: (harness: string, nativeSessionId: string) => void
  activeHarness: HarnessSnapshot | null
}

type DisplayHarness = {
  id: string
  name: string
  available: boolean
  version: string | null
}

function harnessCollapseKey(harnessId: string): string {
  return `harness:${harnessId}`
}

function projectCollapseKey(harnessId: string, dir: string): string {
  return `project:${harnessId}:${normalizePathKey(dir)}`
}

export function Sidebar({
  harnesses,
  selectedHarnessId,
  projectsByHarness,
  selectedDir,
  onSelectHarness,
  onSelectProject,
  onOpenNewSessionDialog,
  onOpenImportDialog,
  allSessions,
  activeSessionId,
  activeNativeSessionId,
  activeHasPendingRequest,
  onSelectSession,
  onStopSession,
  onRemoveSession,
  activeHarness
}: SidebarProps) {
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(
    () => new Set(loadCollapsedDirs())
  )

  const displayHarnesses = useMemo<DisplayHarness[]>(() => {
    const result: DisplayHarness[] = harnesses.map((h) => ({
      id: h.id,
      name: h.name,
      available: h.available,
      version: h.version
    }))
    const knownIds = new Set(result.map((h) => h.id))
    for (const harnessId of projectsByHarness.keys()) {
      if (!knownIds.has(harnessId)) {
        result.push({ id: harnessId, name: harnessId, available: false, version: null })
      }
    }
    return result
  }, [harnesses, projectsByHarness])

  const sessionsByHarnessDir = useMemo(() => {
    const map = new Map<string, SessionSummary[]>()
    for (const session of allSessions) {
      const key = `${session.harness}:${normalizePathKey(session.cwd)}`
      const list = map.get(key)
      if (list) {
        list.push(session)
      } else {
        map.set(key, [session])
      }
    }
    return map
  }, [allSessions])

  const selectedDirKey = selectedDir ? normalizePathKey(selectedDir) : null

  const toggleKey = (key: string): void => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      saveCollapsedDirs([...next])
      return next
    })
  }

  return (
    <aside className="flex h-full w-[268px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground select-none">
      <div className="flex shrink-0 flex-col gap-1.5 px-2.5 pt-3 pb-2">
        <div className="px-1.5 pb-1 text-[13px] font-semibold tracking-tight text-sidebar-foreground">
          Shumi
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenImportDialog}
            title="Import sessions"
            className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-sidebar-border/80 bg-transparent px-2.5 text-[13px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent/70"
          >
            <Download className="size-3.5 shrink-0 text-muted-foreground" />
            <span>Import</span>
          </button>

          <button
            type="button"
            onClick={onOpenNewSessionDialog}
            title="New session"
            className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-sidebar-border bg-sidebar-accent/55 px-2.5 text-[13px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent"
          >
            <Plus className="size-3.5 shrink-0 text-muted-foreground" />
            <span>New</span>
          </button>
        </div>
      </div>

      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <div className="flex flex-col gap-1.5">
          {displayHarnesses.map((harnessItem) => {
            const hKey = harnessCollapseKey(harnessItem.id)
            const harnessCollapsed = collapsedKeys.has(hKey)
            const projects = projectsByHarness.get(harnessItem.id) ?? []
            const isSelectedHarness =
              (selectedHarnessId || activeHarness?.id || '') === harnessItem.id

            return (
              <section
                key={harnessItem.id}
                data-harness-group={harnessItem.id}
                className="flex flex-col"
              >
                <div
                  className={cn(
                    'flex h-7 items-center gap-0.5 rounded-md pr-2 pl-1 transition-colors hover:bg-sidebar-accent/70',
                    isSelectedHarness
                      ? 'text-sidebar-foreground'
                      : 'text-muted-foreground hover:text-sidebar-foreground'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => toggleKey(hKey)}
                    aria-label={
                      harnessCollapsed
                        ? `Expand ${harnessItem.name}`
                        : `Collapse ${harnessItem.name}`
                    }
                    aria-expanded={!harnessCollapsed}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                  >
                    {harnessCollapsed ? (
                      <ChevronRight className="size-3.5" />
                    ) : (
                      <ChevronDown className="size-3.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onSelectHarness(harnessItem.id)
                      if (harnessCollapsed) toggleKey(hKey)
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
                  >
                    <HarnessIcon
                      harnessId={harnessItem.id}
                      active={harnessItem.available && isSelectedHarness}
                      className={cn('size-4', !harnessItem.available && 'opacity-45')}
                    />
                    <span className="min-w-0 truncate text-xs font-semibold tracking-tight">
                      {harnessItem.name}
                    </span>
                    {harnessItem.version && (
                      <span className="truncate font-mono text-3xs text-muted-foreground/70">
                        {harnessItem.version}
                      </span>
                    )}
                  </button>
                </div>

                {!harnessCollapsed && projects.length > 0 && (
                  <div className="mt-0.5 ml-2.5 flex flex-col gap-0.5 border-l border-sidebar-divider pl-1.5">
                    {projects.map((dir) => {
                      const dirKey = normalizePathKey(dir)
                      const pKey = projectCollapseKey(harnessItem.id, dir)
                      const projectSessions =
                        sessionsByHarnessDir.get(`${harnessItem.id}:${dirKey}`) ?? []
                      const projectCollapsed = collapsedKeys.has(pKey)
                      const isActiveProject = isSelectedHarness && selectedDirKey === dirKey
                      const isProjectDraftCurrent = isActiveProject && activeSessionId === null

                      return (
                        <section key={pKey} data-project-group={dir} className="flex flex-col">
                          <div
                            data-current={isProjectDraftCurrent ? 'true' : undefined}
                            className={cn(
                              'flex h-7 items-center gap-0.5 rounded-md pr-2 pl-1 transition-colors',
                              isProjectDraftCurrent
                                ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                                : 'text-sidebar-foreground hover:bg-sidebar-accent/70'
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => toggleKey(pKey)}
                              aria-label={
                                projectCollapsed
                                  ? `Expand ${basenamePath(dir)}`
                                  : `Collapse ${basenamePath(dir)}`
                              }
                              aria-expanded={!projectCollapsed}
                              className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                            >
                              {projectCollapsed ? (
                                <ChevronRight className="size-3.5" />
                              ) : (
                                <ChevronDown className="size-3.5" />
                              )}
                            </button>

                            <button
                              type="button"
                              title={dir}
                              onClick={() => {
                                onSelectProject(harnessItem.id, dir)
                                if (projectCollapsed) toggleKey(pKey)
                              }}
                              className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
                            >
                              <Folder
                                className={cn(
                                  'size-3.5 shrink-0',
                                  isActiveProject ? 'text-foreground' : 'text-muted-foreground'
                                )}
                              />
                              <span
                                className={cn(
                                  'min-w-0 flex-1 truncate text-[13px]',
                                  isActiveProject ? 'font-semibold' : 'font-medium'
                                )}
                              >
                                {basenamePath(dir)}
                              </span>
                              {projectSessions.length > 0 && (
                                <span className="shrink-0 font-mono text-3xs text-muted-foreground/70">
                                  {projectSessions.length}
                                </span>
                              )}
                            </button>
                          </div>

                          {!projectCollapsed && projectSessions.length > 0 && (
                            <div className="mt-0.5 ml-3 flex flex-col gap-0.5 border-l border-sidebar-divider pl-2">
                              {projectSessions.map((session) => {
                                const isSelected =
                                  (activeSessionId !== null && session.id === activeSessionId) ||
                                  (activeNativeSessionId !== null &&
                                    session.nativeSessionId === activeNativeSessionId &&
                                    session.harness === harnessItem.id)
                                const isWaiting = isSelected && activeHasPendingRequest
                                const isRunning = session.active && session.status === 'running'

                                return (
                                  <div
                                    key={`${session.harness}:${session.nativeSessionId}`}
                                    data-current={isSelected ? 'true' : undefined}
                                    className={cn(
                                      'group/row flex h-7 items-center gap-1 rounded-md px-2 transition-colors',
                                      isSelected
                                        ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                                        : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground'
                                    )}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => onSelectSession(session)}
                                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                    >
                                      <span
                                        className={cn(
                                          'size-1.5 shrink-0 rounded-full',
                                          isWaiting
                                            ? 'animate-pulse bg-agent-question'
                                            : isRunning
                                              ? 'animate-pulse bg-agent-working'
                                              : session.active
                                                ? 'bg-status-success'
                                                : 'bg-muted-foreground/30'
                                        )}
                                      />
                                      <span
                                        className={cn(
                                          'min-w-0 flex-1 truncate text-[13px]',
                                          isSelected && 'font-medium'
                                        )}
                                      >
                                        {session.title}
                                      </span>
                                    </button>

                                    {session.updatedAt > 0 && (
                                      <span className="shrink-0 text-2xs text-muted-foreground/70 group-hover/row:hidden">
                                        {formatRelativeTime(session.updatedAt)}
                                      </span>
                                    )}

                                    {session.active ? (
                                      <button
                                        type="button"
                                        onClick={() => onStopSession(session.id)}
                                        title="Stop session"
                                        aria-label="Stop session"
                                        className="hidden size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background/70 hover:text-destructive group-hover/row:flex"
                                      >
                                        <Square className="size-2.5 fill-current" />
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onRemoveSession(session.harness, session.nativeSessionId)
                                        }
                                        title="Remove from list"
                                        aria-label="Remove from list"
                                        className="hidden size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background/70 hover:text-foreground group-hover/row:flex"
                                      >
                                        <X className="size-3" />
                                      </button>
                                    )}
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
      </div>
    </aside>
  )
}
