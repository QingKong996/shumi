import { useMemo, useState } from 'react'
import { AlertCircle, Download, Menu, Plus, X } from 'lucide-react'

import { Composer } from '@/components/composer'
import { ImportSessionDialog } from '@/components/import-session-dialog'
import { MessageList } from '@/components/message-list'
import { NewSessionDialog } from '@/components/new-session-dialog'
import { PromptRequestCard } from '@/components/prompt-request-card'
import { Sidebar } from '@/components/sidebar'
import { useShumi } from '@/hooks/use-shumi'
import { useTheme } from '@/hooks/use-theme'

export function App() {
  const shumi = useShumi()
  useTheme()
  const [newSessionDialogOpen, setNewSessionDialogOpen] = useState(false)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  const status = shumi.sessionView?.status ?? 'idle'
  const activity = shumi.sessionView?.activity ?? null
  const items = shumi.displayItems
  const pendingRequests = shumi.sessionView?.pendingRequests ?? []
  const usage = shumi.sessionView?.usage ?? null
  const turnStartedAt = shumi.sessionView?.turnStartedAt ?? null

  const trackedKeys = useMemo(
    () => new Set(shumi.allSessions.map((s) => `${s.harness}:${s.nativeSessionId}`)),
    [shumi.allSessions]
  )

  const sidebarNode = (
    <Sidebar
      harnesses={shumi.harnesses}
      selectedHarnessId={shumi.selectedHarnessId}
      projectsByHarness={shumi.projectsByHarness}
      selectedDir={shumi.selectedDir}
      onSelectHarness={(harnessId) => {
        shumi.setSelectedHarnessId(harnessId)
      }}
      onSelectProject={(harnessId, dir) => {
        shumi.selectProject(harnessId, dir)
        setMobileMenuOpen(false)
      }}
      onOpenNewSessionDialog={() => setNewSessionDialogOpen(true)}
      onOpenImportDialog={() => setImportDialogOpen(true)}
      allSessions={shumi.allSessions}
      activeSessionId={shumi.activeSnapshot?.sessionId ?? null}
      activeNativeSessionId={shumi.activeSnapshot?.nativeSessionId ?? null}
      activeHasPendingRequest={pendingRequests.length > 0}
      onSelectSession={(summary) => {
        void shumi.openHistorySession(summary)
        setMobileMenuOpen(false)
      }}
      onStopSession={(id) => void shumi.stopSession(id)}
      onRemoveSession={shumi.removeTrackedSession}
      activeHarness={shumi.activeHarness}
    />
  )

  return (
    <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
      <div className="hidden md:flex">{sidebarNode}</div>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="relative z-10 flex h-full">{sidebarNode}</div>
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/40"
          />
        </div>
      )}

      <main className="flex min-w-0 flex-1 flex-col bg-chat-canvas">
        <div className="flex h-9 shrink-0 items-center border-b border-border bg-background px-3 select-none md:hidden">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open menu"
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Menu className="size-4" />
          </button>
        </div>

        {(shumi.errorMessage || shumi.activeHarness?.error) && (
          <div className="flex items-center justify-between gap-2 border-b border-destructive/25 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
            <div className="flex min-w-0 items-center gap-2">
              <AlertCircle className="size-3.5 shrink-0" />
              <span className="truncate select-text">
                {shumi.errorMessage ?? shumi.activeHarness?.error}
              </span>
            </div>
            {shumi.errorMessage && (
              <button
                type="button"
                onClick={shumi.clearError}
                aria-label="Dismiss"
                className="rounded p-0.5 hover:bg-destructive/10"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        )}

        {!shumi.selectedDir && !shumi.activeSnapshot ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setNewSessionDialogOpen(true)}
                className="flex items-center gap-2 rounded-md border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground shadow-xs hover:bg-accent"
              >
                <Plus className="size-3.5 text-muted-foreground" />
                <span>New session</span>
              </button>
              <button
                type="button"
                onClick={() => setImportDialogOpen(true)}
                className="flex items-center gap-2 rounded-md border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground shadow-xs hover:bg-accent"
              >
                <Download className="size-3.5 text-muted-foreground" />
                <span>Import sessions</span>
              </button>
            </div>
          </div>
        ) : (
          <MessageList
            items={items}
            pendingMessageIds={shumi.pendingMessageIds}
            sessionKey={shumi.activeSnapshot?.sessionId ?? shumi.selectedDir}
            status={status}
            activity={activity}
            sendPhase={shumi.sendPhase}
            turnStartedAt={turnStartedAt}
            hasPendingRequest={pendingRequests.length > 0}
          />
        )}

        {pendingRequests.length > 0 && (
          <div className="px-5 pb-2">
            <div className="mx-auto flex w-full max-w-[48rem] flex-col gap-2">
              {pendingRequests.map((req) => (
                <PromptRequestCard
                  key={req.requestId}
                  request={req}
                  onRespond={shumi.respondToPrompt}
                />
              ))}
            </div>
          </div>
        )}

        <Composer
          harness={shumi.activeHarness}
          settings={shumi.effectiveSettings}
          status={status}
          usage={usage}
          disabled={!shumi.activeHarness?.available || !shumi.selectedDir}
          sending={shumi.busyAction}
          focusKey={shumi.activeSnapshot?.sessionId ?? shumi.selectedDir}
          onSend={shumi.sendMessage}
          onInterrupt={shumi.interruptSession}
          onUpdateSettings={shumi.updateSettings}
        />
      </main>

      <NewSessionDialog
        open={newSessionDialogOpen}
        harnesses={shumi.harnesses}
        projectsByHarness={shumi.projectsByHarness}
        initialHarnessId={shumi.selectedHarnessId || shumi.activeHarness?.id || ''}
        initialPath={shumi.selectedDir}
        onOpenChange={setNewSessionDialogOpen}
        onConfirm={(harnessId, cwd) => {
          shumi.startNewDraft(cwd, harnessId)
          setMobileMenuOpen(false)
        }}
      />

      <ImportSessionDialog
        open={importDialogOpen}
        initialHarness={null}
        initialCwd={null}
        harnesses={shumi.harnesses}
        trackedKeys={trackedKeys}
        onOpenChange={setImportDialogOpen}
        onImport={shumi.importSession}
      />
    </div>
  )
}
