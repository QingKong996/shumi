import type { AgentSessionSummary, ListAgentSessionsInput } from '../../shared/agent/api'
import type { HarnessId } from '../../shared/harness'
import { HARNESS_DEFINITIONS } from '../adapter/probe/definitions'
import { listCodexSessions } from './codex-sessions'
import { listPiSessions } from './pi-sessions'

export async function listAgentSessions(
  input: ListAgentSessionsInput,
  onProgress?: (sessions: AgentSessionSummary[]) => void
): Promise<AgentSessionSummary[]> {
  if (input.harness === 'pi') {
    return listPiSessions(input.cwd, onProgress)
  }

  if (input.harness === 'codex') {
    return listCodexSessions(input.cwd, onProgress)
  }

  const byHarness = new Map<HarnessId, AgentSessionSummary[]>()

  const publish = (): AgentSessionSummary[] => {
    const merged: AgentSessionSummary[] = []

    for (const definition of HARNESS_DEFINITIONS) {
      const entries = byHarness.get(definition.id)

      if (entries) {
        merged.push(...entries)
      }
    }

    return merged.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  const emitProgress = (harness: HarnessId, entries: AgentSessionSummary[]): void => {
    byHarness.set(harness, entries)
    onProgress?.(publish())
  }

  const results = await Promise.allSettled(
    HARNESS_DEFINITIONS.map(async (definition) => {
      const entries =
        definition.id === 'pi'
          ? await listPiSessions(input.cwd, (batch) => emitProgress('pi', batch))
          : await listCodexSessions(input.cwd, (batch) => emitProgress('codex', batch))

      emitProgress(definition.id, entries)
      return entries
    })
  )
  const summaries = publish()
  let firstError: unknown = null

  for (const result of results) {
    if (result.status === 'rejected' && firstError === null) {
      firstError = result.reason
    }
  }

  if (
    summaries.length === 0 &&
    firstError !== null &&
    results.every((result) => result.status === 'rejected')
  ) {
    throw firstError
  }

  return summaries
}
