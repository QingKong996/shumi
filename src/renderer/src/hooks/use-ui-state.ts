import { useEffect, useMemo, useRef, useState } from 'react'

import {
  clampLeftSidebarWidth,
  clampRightSidebarWidth,
  loadUiState,
  saveUiState,
  type RightSidebarTab,
  type UiState
} from '@/lib/ui-state'

export type UseUiStateResult = {
  leftSidebarWidth: number
  rightSidebarWidth: number
  rightSidebarOpen: boolean
  rightSidebarTab: RightSidebarTab
  expandedProjectIds: ReadonlySet<string>
  getRightSidebarWidth: () => number
  setLeftSidebarWidth: (width: number) => void
  setRightSidebarWidth: (width: number) => void
  setRightSidebarOpen: (open: boolean) => void
  setRightSidebarTab: (tab: RightSidebarTab) => void
  toggleProjectExpanded: (projectId: string) => void
  expandProject: (projectId: string) => void
  removeExpandedProject: (projectId: string) => void
}

export function useUiState(): UseUiStateResult {
  const [state, setState] = useState<UiState>(loadUiState)
  const latestStateRef = useRef<UiState>(state)

  useEffect(() => {
    const merged: UiState = {
      ...state,
      leftSidebarWidth: latestStateRef.current.leftSidebarWidth,
      rightSidebarWidth: latestStateRef.current.rightSidebarWidth
    }

    latestStateRef.current = merged
    saveUiState(merged)
  }, [state])

  const expandedProjectIds = useMemo(
    () => new Set(state.expandedProjectIds),
    [state.expandedProjectIds]
  )

  const getRightSidebarWidth = (): number => latestStateRef.current.rightSidebarWidth

  const setLeftSidebarWidth = (width: number): void => {
    const nextWidth = clampLeftSidebarWidth(width)

    if (latestStateRef.current.leftSidebarWidth === nextWidth) {
      return
    }

    latestStateRef.current = { ...latestStateRef.current, leftSidebarWidth: nextWidth }
    saveUiState(latestStateRef.current)
  }

  const setRightSidebarWidth = (width: number): void => {
    const nextWidth = clampRightSidebarWidth(width)

    if (latestStateRef.current.rightSidebarWidth === nextWidth) {
      return
    }

    latestStateRef.current = { ...latestStateRef.current, rightSidebarWidth: nextWidth }
    saveUiState(latestStateRef.current)
  }

  const setRightSidebarOpen = (open: boolean): void => {
    setState((current) =>
      current.rightSidebarOpen === open ? current : { ...current, rightSidebarOpen: open }
    )
  }

  const setRightSidebarTab = (tab: RightSidebarTab): void => {
    setState((current) =>
      current.rightSidebarTab === tab ? current : { ...current, rightSidebarTab: tab }
    )
  }

  const toggleProjectExpanded = (projectId: string): void => {
    setState((current) => {
      const exists = current.expandedProjectIds.includes(projectId)

      return {
        ...current,
        expandedProjectIds: exists
          ? current.expandedProjectIds.filter((id) => id !== projectId)
          : [...current.expandedProjectIds, projectId]
      }
    })
  }

  const expandProject = (projectId: string): void => {
    setState((current) =>
      current.expandedProjectIds.includes(projectId)
        ? current
        : { ...current, expandedProjectIds: [...current.expandedProjectIds, projectId] }
    )
  }

  const removeExpandedProject = (projectId: string): void => {
    setState((current) =>
      current.expandedProjectIds.includes(projectId)
        ? {
            ...current,
            expandedProjectIds: current.expandedProjectIds.filter((id) => id !== projectId)
          }
        : current
    )
  }

  return {
    leftSidebarWidth: state.leftSidebarWidth,
    rightSidebarWidth: state.rightSidebarWidth,
    rightSidebarOpen: state.rightSidebarOpen,
    rightSidebarTab: state.rightSidebarTab,
    expandedProjectIds,
    getRightSidebarWidth,
    setLeftSidebarWidth,
    setRightSidebarWidth,
    setRightSidebarOpen,
    setRightSidebarTab,
    toggleProjectExpanded,
    expandProject,
    removeExpandedProject
  }
}
