import { useEffect, useState } from 'react'
import { PanelRightOpen } from 'lucide-react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { useTranslation } from 'react-i18next'

import type { AgentSessionSummary } from '../../shared/agent/api'
import AppSidebar from '@/components/app-sidebar'
import RightSidebar from '@/components/right-sidebar'
import SettingsDialog from '@/components/settings-dialog'
import WorkspacePage from '@/components/workspace-page'
import { useAgentChat } from '@/hooks/use-agent-chat'
import { useProjects } from '@/hooks/use-projects'
import { useTheme } from '@/hooks/use-theme'
import { useUiState } from '@/hooks/use-ui-state'
import {
  LEFT_SIDEBAR_MAX_WIDTH,
  LEFT_SIDEBAR_MIN_WIDTH,
  RIGHT_SIDEBAR_MAX_SIZE,
  RIGHT_SIDEBAR_MIN_WIDTH
} from '@/lib/ui-state'

function App(): React.JSX.Element {
  const { t } = useTranslation()
  const { theme, setTheme } = useTheme()
  const projects = useProjects()
  const agentChat = useAgentChat({ onSessionBound: projects.bindWorkerSession })
  const { importSession } = agentChat
  const uiState = useUiState()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [leftSidebarDefaultWidth] = useState(() => uiState.leftSidebarWidth)
  const [rightSidebarDefaultWidth, setRightSidebarDefaultWidth] = useState(
    () => uiState.rightSidebarWidth
  )

  const activeWorker = projects.activeWorker
  const activeProjectFolderPath = projects.activeProject?.folderPath ?? null
  const activeChat = activeWorker ? agentChat.chats[activeWorker.id] : undefined

  useEffect(() => {
    if (!activeWorker?.sourceSessionId || !activeProjectFolderPath) {
      return
    }

    if (
      activeChat?.linked ||
      activeChat?.ended ||
      activeChat?.status === 'starting' ||
      activeChat?.status === 'running' ||
      activeChat?.status === 'failed' ||
      activeChat?.importError
    ) {
      return
    }

    void importSession(
      activeWorker.id,
      activeWorker.harness,
      activeWorker.sourceSessionCwd ?? activeProjectFolderPath,
      activeWorker.sourceSessionId,
      activeWorker.model,
      activeWorker.effort
    )
  }, [
    activeChat?.ended,
    activeChat?.importError,
    activeChat?.linked,
    activeChat?.status,
    activeProjectFolderPath,
    activeWorker,
    importSession
  ])

  const openRightSidebar = (): void => {
    setRightSidebarDefaultWidth(uiState.getRightSidebarWidth())
    uiState.setRightSidebarOpen(true)
  }

  const selectSession = (session: AgentSessionSummary): void => {
    const workspace = projects.activeWorkspace

    if (!workspace) {
      return
    }

    const existingWorker = workspace.workers.find(
      (worker) =>
        worker.harness === session.harness &&
        worker.sourceSessionId === session.id &&
        !agentChat.chats[worker.id]?.ended
    )

    if (existingWorker) {
      projects.setActiveWorker(workspace.id, existingWorker.id)

      const chat = agentChat.chats[existingWorker.id]

      if (!chat?.linked && chat?.status !== 'starting' && chat?.status !== 'running') {
        void agentChat.importSession(
          existingWorker.id,
          session.harness,
          session.cwd,
          session.id,
          session.model,
          session.effort
        )
      }

      return
    }

    const worker = projects.addWorkerFromSession(workspace.id, session)

    if (worker) {
      void agentChat.importSession(
        worker.id,
        session.harness,
        session.cwd,
        session.id,
        session.model,
        session.effort
      )
    }
  }

  const deleteWorker = (workspaceId: string, workerId: string): void => {
    agentChat.removeWorkers([workerId])
    projects.deleteWorker(workspaceId, workerId)
  }

  const deleteProject = (projectId: string): void => {
    const project = projects.projects.find((entry) => entry.id === projectId)

    if (project) {
      agentChat.removeWorkers(
        project.workspaces.flatMap((workspace) => workspace.workers.map((worker) => worker.id))
      )
    }

    uiState.removeExpandedProject(projectId)
    projects.deleteProject(projectId)
  }

  return (
    <main className="h-screen w-screen overflow-hidden bg-background text-foreground">
      <Group
        id="shumi-shell"
        orientation="horizontal"
        className="h-full w-full"
        resizeTargetMinimumSize={{ coarse: 18, fine: 10 }}
      >
        <Panel
          id="sidebar"
          defaultSize={leftSidebarDefaultWidth}
          minSize={LEFT_SIDEBAR_MIN_WIDTH}
          maxSize={LEFT_SIDEBAR_MAX_WIDTH}
          groupResizeBehavior="preserve-pixel-size"
          className="min-h-0"
          onResize={(size, _id, prevSize) => {
            if (prevSize !== undefined && size.inPixels > 0) {
              uiState.setLeftSidebarWidth(size.inPixels)
            }
          }}
        >
          <AppSidebar
            projects={projects.projects}
            activeWorkspaceId={projects.activeWorkspaceId}
            activeWorkerId={projects.activeWorkerId}
            expandedProjectIds={uiState.expandedProjectIds}
            onToggleProjectExpanded={uiState.toggleProjectExpanded}
            onExpandProject={uiState.expandProject}
            onSelectWorkspace={projects.setActiveWorkspaceId}
            onSelectWorker={projects.setActiveWorker}
            onCreateProject={projects.createProject}
            onCreateWorkspace={projects.createWorkspace}
            onAddWorker={projects.addWorker}
            onDeleteWorker={deleteWorker}
            onDeleteProject={deleteProject}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        </Panel>

        <Separator
          id="sidebar-resizer"
          aria-label={t('app.resizeSidebar')}
          className="relative z-10 w-px shrink-0 cursor-col-resize bg-transparent outline-none transition-colors hover:bg-foreground/20 focus-visible:bg-foreground/35 data-[separator=active]:bg-foreground/30"
        />

        <Panel id="workspace" minSize={360} className="relative min-h-0 min-w-0">
          {!uiState.rightSidebarOpen && (
            <button
              type="button"
              aria-label={t('rightSidebar.open')}
              title={t('rightSidebar.open')}
              className="absolute right-3 top-2.5 z-10 flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={openRightSidebar}
            >
              <PanelRightOpen className="size-4" strokeWidth={1.75} />
            </button>
          )}

          <WorkspacePage
            project={projects.activeProject}
            workspace={projects.activeWorkspace}
            activeWorker={projects.activeWorker}
            agentChat={agentChat}
            onOptionsChange={async (options) => {
              const worker = projects.activeWorker

              if (!projects.activeWorkspace || !worker) {
                return false
              }

              const workspaceId = projects.activeWorkspace.id
              const applied = await agentChat.setOptions(worker.id, options)

              if (applied) {
                projects.updateWorkerOptions(workspaceId, worker.id, options)
              }

              return applied
            }}
          />
        </Panel>

        {uiState.rightSidebarOpen && (
          <>
            <Separator
              id="right-sidebar-resizer"
              aria-label={t('app.resizeRightSidebar')}
              className="relative z-10 w-px shrink-0 cursor-col-resize bg-transparent outline-none transition-colors hover:bg-foreground/20 focus-visible:bg-foreground/35 data-[separator=active]:bg-foreground/30"
            />

            <Panel
              id="right-sidebar"
              defaultSize={rightSidebarDefaultWidth}
              minSize={RIGHT_SIDEBAR_MIN_WIDTH}
              maxSize={RIGHT_SIDEBAR_MAX_SIZE}
              groupResizeBehavior="preserve-pixel-size"
              className="min-h-0"
              onResize={(size, _id, prevSize) => {
                if (prevSize !== undefined && size.inPixels > 0) {
                  uiState.setRightSidebarWidth(size.inPixels)
                }
              }}
            >
              <RightSidebar
                activeTab={uiState.rightSidebarTab}
                projectFolderPath={projects.activeProject?.folderPath ?? null}
                activeWorker={projects.activeWorker}
                onTabChange={uiState.setRightSidebarTab}
                onSelectSession={selectSession}
                onCollapse={() => uiState.setRightSidebarOpen(false)}
              />
            </Panel>
          </>
        )}
      </Group>

      <SettingsDialog
        open={settingsOpen}
        theme={theme}
        onOpenChange={setSettingsOpen}
        onThemeChange={setTheme}
      />
    </main>
  )
}

export default App
