import { CodexHarnessAdapter } from '../adapters/codex'
import { LocalWorkspaceBrowser } from '../adapters/fs'
import { pinoLogger } from '../adapters/logging'
import { PiHarnessAdapter } from '../adapters/pi'
import { HarnessRegistry, SessionManager } from '../core'
import { createShumiServer } from './app'

const host = process.env.SHUMI_HOST ?? process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.SHUMI_PORT ?? process.env.PORT ?? 3333)

const registry = new HarnessRegistry()
registry.register(new CodexHarnessAdapter({ logger: pinoLogger }))
registry.register(new PiHarnessAdapter({ logger: pinoLogger }))

const core = new SessionManager(registry, { logger: pinoLogger })
const workspaceBrowser = new LocalWorkspaceBrowser()
const server = createShumiServer({ core, workspaceBrowser, logger: pinoLogger, host, port })

async function main(): Promise<void> {
  const bound = await server.start()
  pinoLogger.info({ url: `http://${bound.host}:${bound.port}` }, 'Shumi server started')

  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    pinoLogger.info({ signal }, 'Shutting down Shumi server')
    await server.stop()
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((error) => {
  pinoLogger.fatal({ err: error }, 'Shumi server failed to start')
  process.exit(1)
})
