import { useCallback, useEffect, useMemo, useState } from 'react'

import type { ShumiClient } from '@core/ports'
import type { HarnessSnapshot, SessionSnapshot, SessionSummary } from '@core/protocol'
import {
  loadManualDirs,
  loadManualProjects,
  loadSelectedDir,
  loadSelectedHarness,
  loadTrackedSessions,
  saveManualProjects,
  saveSelectedDir,
  saveSelectedHarness,
  saveTrackedSessions,
  type HarnessProjectEntry
} from '@/lib/storage'
import { normalizePathKey } from '@/lib/utils'

function sessionKey(harness: string, nativeSessionId: string): string {
  return `${harness}:${nativeSessionId}`
}

export function useWorkspaceState(
  client: ShumiClient,
  activeSnapshot: SessionSnapshot | null,
  onError: (message: string | null) => void
) {
  const [harnesses, setHarnesses] = useState<HarnessSnapshot[]>([])
  const [selectedHarnessId, setSelectedHarnessIdState] = useState<string>(
    () => loadSelectedHarness() ?? ''
  )
  const [loadingHarness, setLoadingHarness] = useState(true)

  const [activeSessions, setActiveSessions] = useState<SessionSummary[]>([])
  const [trackedSessions, setTrackedSessions] = useState<SessionSummary[]>(loadTrackedSessions)
  const [manualProjects, setManualProjects] = useState<HarnessProjectEntry[]>(loadManualProjects)
  const [selectedDir, setSelectedDirState] = useState<string | null>(loadSelectedDir)

  const activeHarness = useMemo(
    () => harnesses.find((h) => h.id === selectedHarnessId) ?? harnesses[0] ?? null,
    [harnesses, selectedHarnessId]
  )

  const allSessions = useMemo(() => {
    const merged = new Map<string, SessionSummary>()
    for (const item of trackedSessions) {
      merged.set(sessionKey(item.harness, item.nativeSessionId), item)
    }
    for (const active of activeSessions) {
      const key = sessionKey(active.harness, active.nativeSessionId)
      const existing = merged.get(key)
      merged.set(key, {
        ...active,
        title: existing?.title && existing.title !== 'New session' ? existing.title : active.title,
        preview: existing?.preview || active.preview,
        createdAt: existing?.createdAt || active.createdAt,
        updatedAt: Math.max(existing?.updatedAt ?? 0, active.updatedAt)
      })
    }
    return [...merged.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }, [trackedSessions, activeSessions])

  const setSelectedHarnessId = useCallback((harnessId: string) => {
    setSelectedHarnessIdState(harnessId)
    saveSelectedHarness(harnessId || null)
  }, [])

  const projectsByHarness = useMemo(() => {
    const map = new Map<string, string[]>()
    const seenByHarness = new Map<string, Set<string>>()

    const ensureHarness = (harnessId: string): void => {
      if (!harnessId) return
      if (!map.has(harnessId)) {
        map.set(harnessId, [])
        seenByHarness.set(harnessId, new Set())
      }
    }

    const add = (harnessId: string, dir: string | null | undefined): void => {
      if (!harnessId || !dir || !dir.trim()) return
      ensureHarness(harnessId)
      const key = normalizePathKey(dir)
      const seen = seenByHarness.get(harnessId)!
      if (seen.has(key)) return
      seen.add(key)
      map.get(harnessId)!.push(dir)
    }

    for (const h of harnesses) ensureHarness(h.id)
    for (const entry of manualProjects) add(entry.harness, entry.cwd)
    for (const s of allSessions) add(s.harness, s.cwd)
    if (activeSnapshot) add(activeSnapshot.harness, activeSnapshot.cwd)

    return map
  }, [harnesses, manualProjects, allSessions, activeSnapshot])

  const setSelectedDir = useCallback((dir: string | null) => {
    setSelectedDirState(dir)
    saveSelectedDir(dir)
  }, [])

  const ensureProject = useCallback((harnessId: string, dir: string) => {
    const trimmedHarness = harnessId.trim()
    const trimmedDir = dir.trim()
    if (!trimmedHarness || !trimmedDir) return
    const dirKey = normalizePathKey(trimmedDir)
    setManualProjects((prev) => {
      if (
        prev.some(
          (existing) =>
            existing.harness === trimmedHarness && normalizePathKey(existing.cwd) === dirKey
        )
      ) {
        return prev
      }
      const next: HarnessProjectEntry[] = [{ harness: trimmedHarness, cwd: trimmedDir }, ...prev]
      saveManualProjects(next)
      return next
    })
  }, [])

  const selectProject = useCallback(
    (harnessId: string, dir: string) => {
      setSelectedHarnessId(harnessId)
      setSelectedDir(dir)
    },
    [setSelectedHarnessId, setSelectedDir]
  )

  const upsertTrackedSession = useCallback(
    (summary: SessionSummary) => {
      ensureProject(summary.harness, summary.cwd)
      const key = sessionKey(summary.harness, summary.nativeSessionId)
      setTrackedSessions((prev) => {
        const idx = prev.findIndex((item) => sessionKey(item.harness, item.nativeSessionId) === key)
        const nextEntry: SessionSummary = {
          ...summary,
          active: false,
          status: undefined
        }
        const next =
          idx >= 0
            ? prev.map((item, i) => (i === idx ? { ...item, ...nextEntry } : item))
            : [nextEntry, ...prev]
        saveTrackedSessions(next)
        return next
      })
    },
    [ensureProject]
  )

  const removeTrackedSession = useCallback((harness: string, nativeSessionId: string) => {
    const key = sessionKey(harness, nativeSessionId)
    setTrackedSessions((prev) => {
      const next = prev.filter((item) => sessionKey(item.harness, item.nativeSessionId) !== key)
      saveTrackedSessions(next)
      return next
    })
  }, [])

  const refreshHarnesses = useCallback(
    async (cwd?: string | null, force = false) => {
      setLoadingHarness(true)
      try {
        const list = await client.inspectHarnesses({
          ...(cwd ? { cwd } : {}),
          refresh: force
        })
        setHarnesses(list)
        setSelectedHarnessIdState((current) => {
          const next = current && list.some((h) => h.id === current) ? current : (list[0]?.id ?? '')
          saveSelectedHarness(next || null)
          return next
        })
        if (list[0]) {
          const defaultHarnessId = list[0].id
          setManualProjects((prev) => {
            if (prev.length > 0) return prev
            const legacy = loadManualDirs()
            if (legacy.length === 0) return prev
            const migrated = legacy.map((dir) => ({ harness: defaultHarnessId, cwd: dir }))
            saveManualProjects(migrated)
            return migrated
          })
        }
        onError(null)
      } catch (error) {
        onError(error instanceof Error ? error.message : String(error))
      } finally {
        setLoadingHarness(false)
      }
    },
    [client, onError]
  )

  const refreshActiveSessions = useCallback(async () => {
    try {
      const list = await client.listActiveSessions()
      setActiveSessions(list)
      setSelectedDirState((current) => {
        if (current) return current
        const first = list.find((s) => s.cwd)?.cwd ?? null
        if (first) saveSelectedDir(first)
        return first
      })
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    }
  }, [client, onError])

  useEffect(() => {
    void refreshHarnesses(selectedDir, false)
  }, [selectedDir, refreshHarnesses])

  return {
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
  }
}
