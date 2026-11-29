import { randomUUID } from 'node:crypto'

import type {
  AgentSessionSummary,
  ListAgentSessionsInput,
  ResumeAgentSessionInput,
  ShumiAgentApi,
  StartAgentSessionInput,
  StartAgentSessionResult
} from '../../shared/agent/api'
import type {
  ShumiEvent,
  ShumiInput,
  ShumiPromptResponse,
  ShumiSessionOptions
} from '../../shared/agent/events'
import { ShumiEventBus } from './event-bus'
import { createHarnessAdapter } from './harness-launch'
import { listAgentSessions } from './session-catalog'
import { ShumiAgentSession } from './session'

export type ShumiAgentService = Omit<ShumiAgentApi, 'listSessions' | 'onSessionsUpdated'> & {
  listSessions(
    input: ListAgentSessionsInput,
    onProgress?: (sessions: AgentSessionSummary[]) => void
  ): Promise<AgentSessionSummary[]>
  dispose(): Promise<void>
}

export function createShumiAgentService(): ShumiAgentService {
  const sessions = new Map<string, ShumiAgentSession>()
  const stoppingSessions = new Set<Promise<void>>()
  const listeners = new Set<(event: ShumiEvent) => void>()
  let disposed = false

  const requireSession = (sessionId: string): ShumiAgentSession => {
    const session = sessions.get(sessionId)

    if (!session) {
      throw new Error(`Unknown agent session: ${sessionId}`)
    }

    return session
  }

  const startSession = async (
    input: StartAgentSessionInput,
    resumeId?: string
  ): Promise<StartAgentSessionResult> => {
    if (disposed) {
      throw new Error('Agent service is shutting down')
    }

    if (resumeId && stoppingSessions.size > 0) {
      await Promise.allSettled([...stoppingSessions])

      if (disposed) {
        throw new Error('Agent service is shutting down')
      }
    }

    const sessionId = randomUUID()
    const bus = new ShumiEventBus(sessionId)
    const adapter = await createHarnessAdapter(
      input.harness,
      input.cwd,
      {
        emit: (event) => bus.publish(event)
      },
      { resumeId }
    )

    if (disposed) {
      await adapter.stop().catch(() => undefined)
      throw new Error('Agent service is shutting down')
    }

    const session = new ShumiAgentSession(sessionId, bus, adapter)
    const unsubscribe = session.subscribe((event) => {
      for (const listener of [...listeners]) {
        listener(event)
      }

      if (event.payload.type === 'session.ended') {
        unsubscribe()
        sessions.delete(sessionId)
      }
    })

    sessions.set(sessionId, session)

    try {
      const started = await session.start({ ...input, resumeId })
      return { sessionId, ...started }
    } catch (error) {
      sessions.delete(sessionId)
      unsubscribe()
      throw error
    }
  }

  const service: ShumiAgentService = {
    start(input: StartAgentSessionInput): Promise<StartAgentSessionResult> {
      return startSession(input)
    },
    resume(input: ResumeAgentSessionInput): Promise<StartAgentSessionResult> {
      return startSession(input, input.resumeId)
    },
    listSessions(
      input: ListAgentSessionsInput,
      onProgress?: (sessions: AgentSessionSummary[]) => void
    ): Promise<AgentSessionSummary[]> {
      return listAgentSessions(input, onProgress)
    },
    send(sessionId: string, input: ShumiInput): Promise<void> {
      return requireSession(sessionId).send(input)
    },
    cancel(sessionId: string): Promise<void> {
      return requireSession(sessionId).cancel()
    },
    respond(sessionId: string, requestId: string, response: ShumiPromptResponse): Promise<void> {
      return requireSession(sessionId).respond(requestId, response)
    },
    setOptions(sessionId: string, options: ShumiSessionOptions): Promise<void> {
      return requireSession(sessionId).setOptions(options)
    },
    stop(sessionId: string): Promise<void> {
      const task = requireSession(sessionId).stop()
      stoppingSessions.add(task)
      void task.finally(() => stoppingSessions.delete(task))
      return task
    },
    onEvent(listener: (event: ShumiEvent) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async dispose(): Promise<void> {
      disposed = true
      const active = [...sessions.values()]
      sessions.clear()
      await Promise.all(active.map((session) => session.stop().catch(() => undefined)))
      listeners.clear()
    }
  }

  return service
}
