import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type {
  PromptResponse,
  SessionSettings,
  SessionSettingsPatch,
  SessionSnapshot,
  SessionSummary,
  ShumiEvent
} from '@core/protocol'
import {
  applySessionEvents,
  buildSessionView,
  cloneSettings,
  type ChatItem,
  type SessionViewState
} from '@core/session-state'
import { useShumiClient } from '@/context/shumi-client-context'
import { loadActiveSessionId, saveActiveSessionId } from '@/lib/storage'
import { normalizePathKey } from '@/lib/utils'
import { useWorkspaceState } from './use-workspace-state'

const EMPTY_SETTINGS: SessionSettings = { model: null, effort: null, values: {} }

export type SendPhase = 'starting' | 'sending' | null

type OutgoingMessage = {
  id: string
  targetKey: string
  text: string
  timestamp: number
  priorSameTextCount: number
}

function draftTargetKey(harness: string, dir: string): string {
  return `draft:${harness}:${normalizePathKey(dir)}`
}

function countUserMessagesWithText(items: readonly ChatItem[], text: string): number {
  let count = 0
  for (const item of items) {
    if (item.kind === 'message' && item.role === 'user' && item.text.trim() === text) {
      count += 1
    }
  }
  return count
}

export function useShumi() {
  const client = useShumiClient()
  const [activeSnapshot, setActiveSnapshot] = useState<SessionSnapshot | null>(null)
  const [sessionView, setSessionView] = useState<SessionViewState | null>(null)
  const [outgoingMessages, setOutgoingMessages] = useState<OutgoingMessage[]>([])
  const [sendPhase, setSendPhase] = useState<SendPhase>(null)
  const [draftSettingsPatch, setDraftSettingsPatch] = useState<SessionSettingsPatch>({})
  const [busyAction, setBusyAction] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const workspace = useWorkspaceState(client, activeSnapshot, setErrorMessage)
  const {
    harnesses,
    activeHarness,
    selectedHarnessId,
    setSelectedHarnessId,
    loadingHarness,
    refreshHarnesses,
    refreshActiveSessions,
    projectsByHarness,
    selectedDir,
    setSelectedDir,
    ensureProject,
    selectProject,
    allSessions,
    upsertTrackedSession,
    removeTrackedSession
  } = workspace

  const activeSessionIdRef = useRef<string | null>(null)
  activeSessionIdRef.current = activeSnapshot?.sessionId ?? null
  const sessionViewRef = useRef<SessionViewState | null>(null)
  sessionViewRef.current = sessionView
  const seenSeqsRef = useRef<Set<number>>(new Set())
  const pendingEventsRef = useRef<ShumiEvent[]>([])
  const rafIdRef = useRef<number | null>(null)

  const clearPendingEventQueue = useCallback(() => {
    pendingEventsRef.current = []
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
  }, [])

  const applySnapshot = useCallback(
    (snapshot: SessionSnapshot | null) => {
      clearPendingEventQueue()
      if (!snapshot) {
        activeSessionIdRef.current = null
        seenSeqsRef.current = new Set()
        setActiveSnapshot(null)
        setSessionView(null)
        return
      }
      activeSessionIdRef.current = snapshot.sessionId
      seenSeqsRef.current = new Set(snapshot.events.map((event) => event.seq))
      const view = buildSessionView(
        snapshot.history,
        snapshot.events,
        snapshot.settings,
        snapshot.status,
        snapshot.usage
      )
      setActiveSnapshot(snapshot)
      setSessionView(view)
    },
    [clearPendingEventQueue]
  )

  const addProject = useCallback(
    (dir: string, harnessId?: string) => {
      const trimmed = dir.trim()
      const targetHarness = harnessId || activeHarness?.id || harnesses[0]?.id || ''
      if (!trimmed || !targetHarness) return
      ensureProject(targetHarness, trimmed)
      setSelectedHarnessId(targetHarness)
      setSelectedDir(trimmed)
      applySnapshot(null)
      setDraftSettingsPatch({})
      saveActiveSessionId(null)
    },
    [
      activeHarness?.id,
      harnesses,
      ensureProject,
      setSelectedHarnessId,
      setSelectedDir,
      applySnapshot
    ]
  )

  useEffect(() => {
    void refreshActiveSessions()
    const savedId = loadActiveSessionId()
    if (savedId) {
      void client
        .getSession(savedId)
        .then((snapshot) => {
          applySnapshot(snapshot)
          setSelectedHarnessId(snapshot.harness)
          setSelectedDir(snapshot.cwd)
        })
        .catch(() => {
          saveActiveSessionId(null)
        })
    }
  }, [client, refreshActiveSessions, setSelectedHarnessId, setSelectedDir, applySnapshot])

  useEffect(() => {
    const flush = (): void => {
      rafIdRef.current = null
      const batch = pendingEventsRef.current.splice(0)
      if (batch.length === 0) return
      setSessionView((prev) => (prev ? applySessionEvents(prev, batch) : prev))
    }

    const unsubscribe = client.subscribeEvents((message) => {
      if (message.type === 'session.closed') {
        if (message.sessionId === activeSessionIdRef.current) {
          flush()
          setSessionView((prev) =>
            prev ? { ...prev, status: 'ended', activity: null, turnStartedAt: null } : prev
          )
        }
        void refreshActiveSessions()
        return
      }

      if (message.type === 'session.event') {
        const { event } = message
        if (event.sessionId === activeSessionIdRef.current) {
          if (!seenSeqsRef.current.has(event.seq)) {
            seenSeqsRef.current.add(event.seq)
            pendingEventsRef.current.push(event)
            if (rafIdRef.current === null) {
              rafIdRef.current = requestAnimationFrame(flush)
            }
          }
        }

        if (
          event.payload.type === 'turn.completed' ||
          event.payload.type === 'session.started' ||
          event.payload.type === 'session.ended'
        ) {
          void refreshActiveSessions()
        }
      }
    })

    return () => {
      unsubscribe()
      clearPendingEventQueue()
    }
  }, [client, refreshActiveSessions, clearPendingEventQueue])

  const currentTargetKey = activeSnapshot
    ? activeSnapshot.sessionId
    : activeHarness && selectedDir
      ? draftTargetKey(activeHarness.id, selectedDir)
      : null

  useEffect(() => {
    if (!currentTargetKey || outgoingMessages.length === 0) return
    const items = sessionView?.items ?? []
    setOutgoingMessages((prev) => {
      const next = prev.filter((item) => {
        if (item.targetKey !== currentTargetKey) return true
        return countUserMessagesWithText(items, item.text) <= item.priorSameTextCount
      })
      return next.length === prev.length ? prev : next
    })
  }, [currentTargetKey, sessionView?.items, outgoingMessages.length])

  const { displayItems, pendingMessageIds } = useMemo(() => {
    const baseItems = sessionView?.items ?? []
    if (!currentTargetKey || outgoingMessages.length === 0) {
      return { displayItems: baseItems, pendingMessageIds: new Set<string>() }
    }
    const unconfirmed = outgoingMessages.filter(
      (item) =>
        item.targetKey === currentTargetKey &&
        countUserMessagesWithText(baseItems, item.text) <= item.priorSameTextCount
    )
    if (unconfirmed.length === 0) {
      return { displayItems: baseItems, pendingMessageIds: new Set<string>() }
    }
    return {
      displayItems: [
        ...baseItems,
        ...unconfirmed.map<ChatItem>((item) => ({
          kind: 'message',
          id: item.id,
          role: 'user',
          text: item.text,
          reasoning: '',
          streaming: false,
          timestamp: item.timestamp
        }))
      ],
      pendingMessageIds: new Set(unconfirmed.map((item) => item.id))
    }
  }, [sessionView?.items, currentTargetKey, outgoingMessages])

  const effectiveSettings = useMemo<SessionSettings>(() => {
    if (sessionView) {
      return sessionView.settings
    }
    const base = activeHarness?.currentSettings
      ? cloneSettings(activeHarness.currentSettings)
      : cloneSettings(EMPTY_SETTINGS)
    return {
      model: draftSettingsPatch.model !== undefined ? draftSettingsPatch.model : base.model,
      effort: draftSettingsPatch.effort !== undefined ? draftSettingsPatch.effort : base.effort,
      values: {
        ...base.values,
        ...(draftSettingsPatch.values ?? {})
      }
    }
  }, [sessionView, activeHarness, draftSettingsPatch])

  const startNewDraft = useCallback(
    (dir?: string, harnessId?: string) => {
      const targetHarness = harnessId || activeHarness?.id || harnesses[0]?.id || ''
      if (targetHarness) {
        setSelectedHarnessId(targetHarness)
      }
      if (dir) {
        if (targetHarness) ensureProject(targetHarness, dir)
        setSelectedDir(dir)
      }
      applySnapshot(null)
      setDraftSettingsPatch({})
      saveActiveSessionId(null)
      setErrorMessage(null)
    },
    [
      activeHarness?.id,
      harnesses,
      ensureProject,
      setSelectedHarnessId,
      setSelectedDir,
      applySnapshot
    ]
  )

  const openHistorySession = useCallback(
    async (summary: SessionSummary) => {
      setBusyAction(true)
      setErrorMessage(null)
      try {
        const snapshot = await client.resumeSession({
          harness: summary.harness,
          resumeId: summary.nativeSessionId
        })
        const resolvedTitle = summary.title || snapshot.title
        applySnapshot({ ...snapshot, title: resolvedTitle })
        saveActiveSessionId(snapshot.sessionId)
        setSelectedHarnessId(snapshot.harness)
        setSelectedDir(snapshot.cwd)
        upsertTrackedSession({
          ...summary,
          cwd: snapshot.cwd,
          title: resolvedTitle,
          model: snapshot.settings.model,
          effort: snapshot.settings.effort,
          updatedAt: Math.max(summary.updatedAt, Date.now())
        })
        void refreshActiveSessions()
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error))
      } finally {
        setBusyAction(false)
      }
    },
    [
      client,
      refreshActiveSessions,
      setSelectedHarnessId,
      setSelectedDir,
      upsertTrackedSession,
      applySnapshot
    ]
  )

  const importSession = useCallback(
    async (summary: SessionSummary, openAfterImport: boolean) => {
      upsertTrackedSession(summary)
      if (openAfterImport) {
        await openHistorySession(summary)
      } else if (!selectedDir) {
        setSelectedHarnessId(summary.harness)
        setSelectedDir(summary.cwd)
      }
    },
    [upsertTrackedSession, openHistorySession, selectedDir, setSelectedHarnessId, setSelectedDir]
  )

  const sendMessage = useCallback(
    async (text: string): Promise<boolean> => {
      const trimmed = text.trim()
      if (!trimmed) return false

      setErrorMessage(null)
      const currentView = sessionViewRef.current
      let targetSessionId = activeSessionIdRef.current
      let currentSnap = activeSnapshot
      const needsNewSession = !targetSessionId || currentView?.status === 'ended'

      if (needsNewSession) {
        if (!activeHarness) {
          setErrorMessage('No harness available')
          return false
        }
        if (!selectedDir) {
          setErrorMessage('Select a workspace directory first')
          return false
        }
      }

      const now = Date.now()
      const outgoingId = `outgoing:${now}:${Math.random().toString(36).slice(2, 8)}`
      const initialKey = needsNewSession
        ? draftTargetKey(activeHarness!.id, selectedDir!)
        : targetSessionId!
      const priorSameTextCount = needsNewSession
        ? 0
        : countUserMessagesWithText(currentView?.items ?? [], trimmed)

      setOutgoingMessages((prev) => [
        ...prev,
        { id: outgoingId, targetKey: initialKey, text: trimmed, timestamp: now, priorSameTextCount }
      ])

      const rollbackOutgoing = (): void => {
        setOutgoingMessages((prev) => prev.filter((item) => item.id !== outgoingId))
      }

      if (needsNewSession) {
        setBusyAction(true)
        setSendPhase('starting')
        try {
          const hasDraftPatch =
            draftSettingsPatch.model !== undefined ||
            draftSettingsPatch.effort !== undefined ||
            (draftSettingsPatch.values && Object.keys(draftSettingsPatch.values).length > 0)

          const snapshot = await client.createSession({
            harness: activeHarness!.id,
            cwd: selectedDir!,
            ...(hasDraftPatch ? { settings: draftSettingsPatch } : {})
          })
          const title = trimmed.slice(0, 80)
          const updatedSnap = { ...snapshot, title }
          setOutgoingMessages((prev) =>
            prev.map((item) =>
              item.id === outgoingId ? { ...item, targetKey: snapshot.sessionId } : item
            )
          )
          applySnapshot(updatedSnap)
          currentSnap = updatedSnap
          saveActiveSessionId(snapshot.sessionId)
          setDraftSettingsPatch({})
          targetSessionId = snapshot.sessionId
          upsertTrackedSession({
            id: snapshot.nativeSessionId,
            harness: snapshot.harness,
            nativeSessionId: snapshot.nativeSessionId,
            cwd: snapshot.cwd,
            title,
            preview: trimmed,
            model: snapshot.settings.model,
            effort: snapshot.settings.effort,
            createdAt: now,
            updatedAt: now,
            active: false
          })
          void refreshActiveSessions()
        } catch (error) {
          rollbackOutgoing()
          setSendPhase(null)
          setErrorMessage(error instanceof Error ? error.message : String(error))
          return false
        } finally {
          setBusyAction(false)
        }
      } else if (currentSnap) {
        upsertTrackedSession({
          id: currentSnap.nativeSessionId,
          harness: currentSnap.harness,
          nativeSessionId: currentSnap.nativeSessionId,
          cwd: currentSnap.cwd,
          title: currentSnap.title === 'New session' ? trimmed.slice(0, 80) : currentSnap.title,
          preview: trimmed,
          model: currentView?.settings.model ?? currentSnap.settings.model,
          effort: currentView?.settings.effort ?? currentSnap.settings.effort,
          createdAt: now,
          updatedAt: now,
          active: false
        })
      }

      setSendPhase('sending')
      try {
        await client.sendMessage(targetSessionId!, trimmed)
        return true
      } catch (error) {
        rollbackOutgoing()
        setErrorMessage(error instanceof Error ? error.message : String(error))
        return false
      } finally {
        setSendPhase(null)
      }
    },
    [
      client,
      activeHarness,
      selectedDir,
      draftSettingsPatch,
      activeSnapshot,
      applySnapshot,
      refreshActiveSessions,
      upsertTrackedSession
    ]
  )

  const interruptSession = useCallback(async () => {
    const id = activeSessionIdRef.current
    if (!id) return
    try {
      await client.interrupt(id)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error))
    }
  }, [client])

  const updateSettings = useCallback(
    async (patch: SessionSettingsPatch) => {
      const id = activeSessionIdRef.current
      if (!id || sessionViewRef.current?.status === 'ended') {
        setDraftSettingsPatch((prev) => ({
          ...prev,
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
          ...(patch.values ? { values: { ...(prev.values ?? {}), ...patch.values } } : {})
        }))
        return
      }
      try {
        await client.updateSettings(id, patch)
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error))
      }
    },
    [client]
  )

  const respondToPrompt = useCallback(
    async (requestId: string, response: PromptResponse) => {
      const id = activeSessionIdRef.current
      if (!id) return
      try {
        await client.respond(id, requestId, response)
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error))
      }
    },
    [client]
  )

  const stopSession = useCallback(
    async (sessionId: string) => {
      try {
        await client.stopSession(sessionId)
        if (activeSessionIdRef.current === sessionId) {
          applySnapshot(null)
          saveActiveSessionId(null)
        }
        void refreshActiveSessions()
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : String(error))
      }
    },
    [client, refreshActiveSessions, applySnapshot]
  )

  return {
    harnesses,
    activeHarness,
    selectedHarnessId,
    setSelectedHarnessId,
    loadingHarness,
    refreshHarnesses,
    projectsByHarness,
    selectedDir,
    setSelectedDir,
    selectProject,
    addProject,
    allSessions,
    activeSnapshot,
    sessionView,
    displayItems,
    pendingMessageIds,
    sendPhase,
    effectiveSettings,
    busyAction,
    errorMessage,
    clearError: () => setErrorMessage(null),
    startNewDraft,
    openHistorySession,
    importSession,
    removeTrackedSession,
    sendMessage,
    interruptSession,
    updateSettings,
    respondToPrompt,
    stopSession
  }
}
