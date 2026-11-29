import { useState } from 'react'
import { Codex, Pi } from '@lobehub/icons'
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Layers,
  Plus,
  Settings,
  Trash2
} from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { useTranslation } from 'react-i18next'

import type { HarnessId } from '../../../shared/harness'
import type { ProjectItem, WorkspaceItem } from '@/lib/projects'
import { cn } from '@/lib/utils'
import AddWorkerPopover from './add-worker-popover'
import { CreateProjectDialog, CreateWorkspaceDialog } from './project-dialogs'

type SidebarProps = {
  projects: ProjectItem[]
  activeWorkspaceId: string | null
  activeWorkerId: string | null
  expandedProjectIds: ReadonlySet<string>
  onToggleProjectExpanded: (projectId: string) => void
  onExpandProject: (projectId: string) => void
  onSelectWorkspace: (workspaceId: string) => void
  onSelectWorker: (workspaceId: string, workerId: string) => void
  onCreateProject: (name: string, folderPath: string) => ProjectItem
  onCreateWorkspace: (projectId: string, name: string) => WorkspaceItem | null
  onAddWorker: (workspaceId: string, harness: HarnessId) => void
  onDeleteWorker: (workspaceId: string, workerId: string) => void
  onDeleteProject: (projectId: string) => void
  onOpenSettings: () => void
}

function AppSidebar({
  projects,
  activeWorkspaceId,
  activeWorkerId,
  expandedProjectIds,
  onToggleProjectExpanded,
  onExpandProject,
  onSelectWorkspace,
  onSelectWorker,
  onCreateProject,
  onCreateWorkspace,
  onAddWorker,
  onDeleteWorker,
  onDeleteProject,
  onOpenSettings
}: SidebarProps): React.JSX.Element {
  const { t } = useTranslation()
  const [createProjectOpen, setCreateProjectOpen] = useState(false)
  const [workspaceProjectId, setWorkspaceProjectId] = useState<string | null>(null)

  const handleCreateProject = (name: string, folderPath: string): void => {
    const project = onCreateProject(name, folderPath)

    onExpandProject(project.id)
  }

  const handleCreateWorkspace = (projectId: string, name: string): void => {
    onCreateWorkspace(projectId, name)
    onExpandProject(projectId)
  }

  const confirmDeleteProject = (project: ProjectItem): void => {
    if (window.confirm(t('project.deleteConfirm', { name: project.name }))) {
      onDeleteProject(project.id)
    }
  }

  const selectedWorkspaceProject = projects.find((project) => project.id === workspaceProjectId)

  return (
    <>
      <aside className="flex h-full w-full flex-col bg-sidebar text-sidebar-foreground">
        <div className="flex h-12 shrink-0 items-center px-3 pt-1">
          <span className="px-1 text-base font-semibold tracking-tight">Shumi</span>
        </div>

        <div className="mt-8 flex h-6 shrink-0 items-center justify-between px-3">
          <span className="text-xs font-medium text-muted-foreground">{t('sidebar.projects')}</span>
          <button
            type="button"
            aria-label={t('project.create')}
            title={t('project.create')}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => setCreateProjectOpen(true)}
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>

        <nav
          className="flex-1 space-y-1 overflow-y-auto px-2.5 pb-2 pt-1"
          aria-label={t('sidebar.navigation')}
        >
          {projects.map((project) => {
            const hasActiveWorkspace = project.workspaces.some(
              (workspace) => workspace.id === activeWorkspaceId
            )
            const isExpanded = expandedProjectIds.has(project.id) || hasActiveWorkspace

            return (
              <div key={project.id} className="space-y-0.5">
                <div
                  className={cn(
                    'group flex h-8 items-center rounded-md transition-colors hover:bg-sidebar-accent/50',
                    hasActiveWorkspace && 'text-sidebar-foreground'
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    className={cn(
                      'flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                      hasActiveWorkspace
                        ? 'font-medium text-sidebar-foreground'
                        : 'text-muted-foreground'
                    )}
                    onClick={() => onToggleProjectExpanded(project.id)}
                  >
                    {isExpanded ? (
                      <ChevronDown
                        className="size-3.5 shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                      />
                    ) : (
                      <ChevronRight
                        className="size-3.5 shrink-0 text-muted-foreground"
                        strokeWidth={1.75}
                      />
                    )}
                    <Folder className="size-4 shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{project.name}</span>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 pr-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    <button
                      type="button"
                      aria-label={t('workspace.create')}
                      title={t('workspace.create')}
                      className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={() => setWorkspaceProjectId(project.id)}
                    >
                      <FolderPlus className="size-3.5" strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      aria-label={t('project.delete')}
                      title={t('project.delete')}
                      className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-danger focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={() => confirmDeleteProject(project)}
                    >
                      <Trash2 className="size-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="space-y-0.5 pl-5">
                    {project.workspaces.map((workspace) => {
                      const isActive = workspace.id === activeWorkspaceId

                      return (
                        <div key={workspace.id} className="space-y-0.5">
                          <div
                            className={cn(
                              'group flex h-8 items-center rounded-md transition-colors hover:bg-sidebar-accent/50',
                              isActive && 'text-sidebar-foreground'
                            )}
                          >
                            <button
                              type="button"
                              aria-current={isActive ? 'true' : undefined}
                              className={cn(
                                'flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                                isActive
                                  ? 'font-medium text-sidebar-accent-foreground'
                                  : 'text-muted-foreground hover:text-sidebar-accent-foreground'
                              )}
                              onClick={() => onSelectWorkspace(workspace.id)}
                            >
                              <Layers className="size-3.5 shrink-0" strokeWidth={1.75} />
                              <span className="truncate">{workspace.name}</span>
                            </button>

                            <AddWorkerPopover
                              workspaceName={workspace.name}
                              onOpen={() => onSelectWorkspace(workspace.id)}
                              onCreate={(harness) => onAddWorker(workspace.id, harness)}
                            />
                          </div>

                          {workspace.workers.length > 0 && (
                            <div className="ml-3 space-y-0.5">
                              {workspace.workers.map((worker) => {
                                const isActiveWorker = isActive && worker.id === activeWorkerId

                                return (
                                  <ContextMenu.Root key={worker.id}>
                                    <ContextMenu.Trigger asChild>
                                      <button
                                        type="button"
                                        aria-current={isActiveWorker ? 'page' : undefined}
                                        title={worker.model ?? undefined}
                                        className={cn(
                                          'flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                                          isActiveWorker
                                            ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                                            : 'text-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground'
                                        )}
                                        onClick={() => onSelectWorker(workspace.id, worker.id)}
                                      >
                                        <WorkerGlyph harness={worker.harness} />
                                        <span className="min-w-0 flex-1 truncate">
                                          {worker.name}
                                        </span>
                                      </button>
                                    </ContextMenu.Trigger>

                                    <ContextMenu.Portal>
                                      <ContextMenu.Content className="z-[60] min-w-36 origin-[var(--radix-context-menu-content-transform-origin)] overflow-hidden rounded-xl border border-border-strong bg-surface p-1 text-foreground shadow-popover outline-none data-[state=closed]:animate-select-out data-[state=open]:animate-select-in motion-reduce:animate-none">
                                        <ContextMenu.Item
                                          className="flex cursor-default select-none items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-danger outline-none transition-colors focus:bg-danger-solid/10 focus:text-danger"
                                          onSelect={() => onDeleteWorker(workspace.id, worker.id)}
                                        >
                                          <Trash2
                                            className="size-3.5 shrink-0"
                                            strokeWidth={1.75}
                                          />
                                          <span>{t('worker.delete')}</span>
                                        </ContextMenu.Item>
                                      </ContextMenu.Content>
                                    </ContextMenu.Portal>
                                  </ContextMenu.Root>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {project.workspaces.length === 0 && (
                      <button
                        type="button"
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        onClick={() => setWorkspaceProjectId(project.id)}
                      >
                        <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
                        <span className="truncate">{t('workspace.create')}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </nav>

        <div className="mt-auto p-2">
          <button
            type="button"
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent/50 hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={onOpenSettings}
          >
            <Settings className="size-4 shrink-0" strokeWidth={1.75} />
            <span>{t('sidebar.settings')}</span>
          </button>
        </div>
      </aside>

      {createProjectOpen && (
        <CreateProjectDialog
          open={createProjectOpen}
          onOpenChange={setCreateProjectOpen}
          onCreate={handleCreateProject}
        />
      )}

      {workspaceProjectId !== null && (
        <CreateWorkspaceDialog
          open
          title={t('workspace.createIn', {
            project: selectedWorkspaceProject?.name ?? ''
          })}
          onOpenChange={(open) => {
            if (!open) {
              setWorkspaceProjectId(null)
            }
          }}
          onCreate={(name) => {
            handleCreateWorkspace(workspaceProjectId, name)
          }}
        />
      )}
    </>
  )
}

function WorkerGlyph({ harness }: { harness: HarnessId }): React.JSX.Element {
  const Icon = harness === 'pi' ? Pi : Codex

  return <Icon size={14} className="shrink-0" aria-hidden="true" />
}

export default AppSidebar
