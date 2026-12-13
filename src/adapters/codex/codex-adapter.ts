import {
  noopLogger,
  type CoreLogger,
  type HarnessAdapter,
  type HarnessInspectParams,
  type HarnessSession,
  type HarnessSnapshot,
  type ListHarnessSessionsQuery,
  type OpenHarnessSessionInput,
  type SessionEventSink,
  type SessionSummary
} from '../../core'
import { spawnJsonlRpcProcess } from './jsonl-rpc'
import { inspectCodex, listCodexSessions, resolveCodexExecutable } from './probe'
import { CodexHarnessSession } from './session'

export type CodexHarnessAdapterOptions = {
  logger?: CoreLogger
}

export class CodexHarnessAdapter implements HarnessAdapter {
  readonly id = 'codex'
  readonly name = 'Codex'
  private readonly logger: CoreLogger

  constructor(options: CodexHarnessAdapterOptions = {}) {
    this.logger = options.logger ?? noopLogger
  }

  inspect(params?: HarnessInspectParams): Promise<HarnessSnapshot> {
    return inspectCodex(params, this.logger)
  }

  listSessions(query?: ListHarnessSessionsQuery): Promise<SessionSummary[]> {
    return listCodexSessions(query)
  }

  async openSession(
    input: OpenHarnessSessionInput,
    sink: SessionEventSink
  ): Promise<HarnessSession> {
    const executable = await resolveCodexExecutable()
    if (!executable) {
      throw new Error('Codex CLI was not found on this machine')
    }

    const transport = spawnJsonlRpcProcess({
      executable,
      args: ['app-server'],
      cwd: input.cwd || process.cwd(),
      env: { ...process.env }
    })

    const session = new CodexHarnessSession(transport, sink)
    await session.open(input)
    return session
  }
}
