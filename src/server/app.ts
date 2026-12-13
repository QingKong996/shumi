import { existsSync, readFileSync, statSync } from 'node:fs'
import type { Server } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { WebSocket, WebSocketServer } from 'ws'

import { noopLogger, type CoreLogger, type ShumiCore, type WorkspaceBrowser } from '../core/ports'
import {
  createSessionSchema,
  promptResponseSchema,
  resumeSessionSchema,
  sendMessageSchema,
  updateSettingsSchema,
  type WsServerMessage
} from '../core/protocol'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2'
}

export type ShumiServerOptions = {
  core: ShumiCore
  workspaceBrowser: WorkspaceBrowser
  logger?: CoreLogger
  host?: string
  port?: number
  webDistDir?: string
}

export type ShumiServer = {
  app: Hono
  core: ShumiCore
  start: () => Promise<{ host: string; port: number }>
  stop: () => Promise<void>
}

export function createShumiServer(options: ShumiServerOptions): ShumiServer {
  const { core, workspaceBrowser } = options
  const logger = options.logger ?? noopLogger
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 3333
  const webDistDir = resolve(options.webDistDir ?? join(process.cwd(), 'dist', 'web'))
  const app = new Hono()

  app.use('/api/*', cors())

  app.onError((error, c) => {
    logger.error({ err: error, path: c.req.path }, 'HTTP request failed')
    const message = error instanceof Error ? error.message : 'Internal server error'
    return c.json({ error: message }, 500)
  })

  app.get('/api/health', (c) => c.json({ status: 'ok', time: Date.now() }))

  app.get('/api/harnesses', async (c) => {
    const cwd = c.req.query('cwd') || undefined
    const refresh = c.req.query('refresh') === 'true'
    const snapshots = await core.inspectHarnesses({ cwd, refresh })
    return c.json(snapshots)
  })

  app.get('/api/fs/roots', (c) => c.json(workspaceBrowser.listRoots()))

  app.get('/api/fs/list', (c) => {
    const targetPath = c.req.query('path') || undefined
    try {
      return c.json(workspaceBrowser.listDirectory(targetPath))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to read directory'
      return c.json({ error: message }, 400)
    }
  })

  app.get('/api/sessions', (c) => {
    const harness = c.req.query('harness') || undefined
    const cwd = c.req.query('cwd') || undefined
    return c.json(core.listActiveSessions({ harness, cwd }))
  })

  app.get('/api/sessions/discover', async (c) => {
    const harness = c.req.query('harness') || undefined
    const cwd = c.req.query('cwd') || undefined
    const sessions = await core.discoverSessions({ harness, cwd })
    return c.json(sessions)
  })

  app.post('/api/sessions', async (c) => {
    const parsed = createSessionSchema.safeParse(await c.req.json())
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400)
    }
    const snapshot = await core.createSession(parsed.data)
    return c.json(snapshot)
  })

  app.post('/api/sessions/resume', async (c) => {
    const parsed = resumeSessionSchema.safeParse(await c.req.json())
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400)
    }
    const snapshot = await core.resumeSession(parsed.data)
    return c.json(snapshot)
  })

  app.get('/api/sessions/:id', (c) => {
    const snapshot = core.getSnapshot(c.req.param('id'))
    if (!snapshot) {
      return c.json({ error: 'Session not found' }, 404)
    }
    return c.json(snapshot)
  })

  app.post('/api/sessions/:id/messages', async (c) => {
    const parsed = sendMessageSchema.safeParse(await c.req.json())
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400)
    }
    await core.sendMessage(c.req.param('id'), parsed.data.text)
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/interrupt', async (c) => {
    await core.interrupt(c.req.param('id'))
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/settings', async (c) => {
    const parsed = updateSettingsSchema.safeParse(await c.req.json())
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400)
    }
    const settings = await core.updateSettings(c.req.param('id'), parsed.data)
    return c.json(settings)
  })

  app.post('/api/sessions/:id/respond', async (c) => {
    const parsed = promptResponseSchema.safeParse(await c.req.json())
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400)
    }
    await core.respond(c.req.param('id'), parsed.data.requestId, parsed.data.response)
    return c.json({ ok: true })
  })

  app.post('/api/sessions/:id/stop', async (c) => {
    await core.stopSession(c.req.param('id'))
    return c.json({ ok: true })
  })

  // Serve built Web GUI assets when dist/web exists
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/') || c.req.path === '/ws') {
      return c.notFound()
    }
    if (!existsSync(webDistDir)) {
      return c.text('Web assets not built. Run npm run build:web or use npm run dev.', 404)
    }
    const relPath = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '')
    const candidate = resolve(webDistDir, relPath)
    const safeTarget =
      candidate.startsWith(webDistDir) && existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : join(webDistDir, 'index.html')

    if (!existsSync(safeTarget)) {
      return c.notFound()
    }

    const mime = MIME_TYPES[extname(safeTarget).toLowerCase()] ?? 'application/octet-stream'
    return new Response(readFileSync(safeTarget), {
      headers: { 'Content-Type': mime }
    })
  })

  let httpServer: Server | null = null
  let wss: WebSocketServer | null = null
  const wsClients = new Set<WebSocket>()

  const broadcast = (message: WsServerMessage): void => {
    const payload = JSON.stringify(message)
    for (const client of wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload)
      }
    }
  }

  const unsubscribeEvents = core.onEvent((event) => broadcast({ type: 'session.event', event }))
  const unsubscribeClosed = core.onSessionClosed((sessionId) =>
    broadcast({ type: 'session.closed', sessionId })
  )

  const start = async (): Promise<{ host: string; port: number }> => {
    return new Promise((resolveStart, rejectStart) => {
      let settled = false
      const server = serve(
        {
          fetch: app.fetch,
          hostname: host,
          port
        },
        (info) => {
          if (settled) return
          settled = true
          httpServer = server as unknown as Server
          wss = new WebSocketServer({ server: httpServer, path: '/ws' })

          wss.on('connection', (ws) => {
            wsClients.add(ws)
            ws.on('close', () => wsClients.delete(ws))
            ws.on('error', () => wsClients.delete(ws))
          })

          resolveStart({ host, port: info.port })
        }
      )

      const nodeServer = server as unknown as Server
      nodeServer.once('error', (error) => {
        if (settled) {
          logger.error({ err: error }, 'HTTP server error')
          return
        }
        settled = true
        rejectStart(error)
      })
    })
  }

  const stop = async (): Promise<void> => {
    unsubscribeEvents()
    unsubscribeClosed()

    for (const client of wsClients) {
      try {
        client.terminate()
      } catch {
        // Ignore termination failures
      }
    }
    wsClients.clear()

    if (wss) {
      await new Promise<void>((res) => wss!.close(() => res()))
      wss = null
    }

    if (httpServer) {
      await new Promise<void>((res) => httpServer!.close(() => res()))
      httpServer = null
    }

    await core.disposeAll()
  }

  return { app, core, start, stop }
}
