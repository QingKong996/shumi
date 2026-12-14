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
import { inspectPi, resolvePiExecutable } from './probe'
import { spawnPiRpcProcess } from './rpc-transport'
import { PiHarnessSession } from './session'
import { findPiSessionFileById, listPiSessions } from './sessions-store'

export type PiHarnessAdapterOptions = {
  logger?: CoreLogger
}

export class PiHarnessAdapter implements HarnessAdapter {
  readonly id = 'pi'
  readonly name = 'Pi'
  private readonly logger: CoreLogger

  constructor(options: PiHarnessAdapterOptions = {}) {
    this.logger = options.logger ?? noopLogger
  }

  inspect(params?: HarnessInspectParams): Promise<HarnessSnapshot> {
    return inspectPi(params, this.logger)
  }

  listSessions(query?: ListHarnessSessionsQuery): Promise<SessionSummary[]> {
    return listPiSessions(query)
  }

  async openSession(
    input: OpenHarnessSessionInput,
    sink: SessionEventSink
  ): Promise<HarnessSession> {
    const executable = await resolvePiExecutable()
    if (!executable) {
      throw new Error('Pi CLI was not found on this machine')
    }

    const args = ['--mode', 'rpc']
    if (input.resumeId) {
      const resolvedFile = await findPiSessionFileById(input.resumeId, input.cwd)
      args.push('--session', resolvedFile ?? input.resumeId)
    }

    const transport = spawnPiRpcProcess({
      executable,
      args,
      cwd: input.cwd || process.cwd(),
      env: { ...process.env }
    })

    const session = new PiHarnessSession(transport, sink)
    await session.open(input)
    return session
  }
}
