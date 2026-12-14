import { randomUUID } from 'node:crypto'

import { LocalWorkspaceBrowser } from '../../src/adapters/fs'
import {
  HarnessRegistry,
  SessionManager,
  type HarnessAdapter,
  type HarnessSession,
  type HarnessSnapshot,
  type HistoryEntry,
  type OpenHarnessSessionInput,
  type PromptResponse,
  type SessionEventSink,
  type SessionSettings,
  type SessionSettingsPatch,
  type SessionSummary,
  type ToolCallData
} from '../../src/core'
import { createShumiServer } from '../../src/server/app'
import { createPiE2EFixture } from './pi-e2e-fixture'

const ALPHA_DIR = 'C:\\workspace\\alpha'
const BETA_DIR = 'C:\\workspace\\beta'

const HISTORY_SESSIONS: SessionSummary[] = [
  {
    id: 'hist-alpha-1',
    harness: 'codex',
    nativeSessionId: 'hist-alpha-1',
    cwd: ALPHA_DIR,
    title: 'Alpha legacy thread',
    preview: 'Initial alpha prompt',
    model: 'model-alpha',
    effort: 'low',
    createdAt: Date.now() - 3600_000,
    updatedAt: Date.now() - 600_000,
    active: false
  },
  {
    id: 'hist-beta-1',
    harness: 'codex',
    nativeSessionId: 'hist-beta-1',
    cwd: BETA_DIR,
    title: 'Beta legacy thread',
    preview: 'Initial beta prompt',
    model: 'model-beta',
    effort: 'medium',
    createdAt: Date.now() - 7200_000,
    updatedAt: Date.now() - 1200_000,
    active: false
  }
]

class E2EHarnessAdapter implements HarnessAdapter {
  readonly id: string
  readonly name: string
  private readonly version: string
  private readonly defaultModel: { id: string; name: string }
  private readonly historySessions: SessionSummary[]
  private counter = 0

  constructor(options: {
    id: string
    name: string
    version: string
    defaultModel: { id: string; name: string }
    historySessions?: SessionSummary[]
  }) {
    this.id = options.id
    this.name = options.name
    this.version = options.version
    this.defaultModel = options.defaultModel
    this.historySessions = options.historySessions ?? []
  }

  async inspect(params?: { cwd?: string }): Promise<HarnessSnapshot> {
    return {
      id: this.id,
      name: this.name,
      available: true,
      executable: `/e2e/${this.id}`,
      version: this.version,
      cwd: params?.cwd ?? null,
      models: [
        {
          id: this.defaultModel.id,
          name: this.defaultModel.name,
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'low',
          isDefault: true
        },
        {
          id: 'model-beta',
          name: 'Model Beta',
          reasoningEfforts: ['medium'],
          defaultReasoningEffort: 'medium',
          isDefault: false
        }
      ],
      currentSettings: {
        model: this.defaultModel.id,
        effort: 'low',
        values: {
          approvalPolicy: 'on-request',
          sandbox: 'workspace-write'
        }
      },
      settingFields: [
        {
          key: 'approvalPolicy',
          label: 'Approval',
          group: 'security',
          options: [
            { value: 'untrusted', label: 'Untrusted' },
            { value: 'on-request', label: 'On Request' },
            { value: 'never', label: 'Never' }
          ],
          currentValue: 'on-request'
        },
        {
          key: 'sandbox',
          label: 'Sandbox',
          group: 'security',
          options: [
            { value: 'read-only', label: 'Read Only' },
            { value: 'workspace-write', label: 'Workspace Write' },
            { value: 'danger-full-access', label: 'Full Access' }
          ],
          currentValue: 'workspace-write'
        }
      ]
    }
  }

  async listSessions(query?: { cwd?: string }): Promise<SessionSummary[]> {
    if (!query?.cwd) return [...this.historySessions]
    const target = query.cwd.toLowerCase()
    return this.historySessions.filter((s) => s.cwd.toLowerCase() === target)
  }

  async openSession(
    input: OpenHarnessSessionInput,
    sink: SessionEventSink
  ): Promise<HarnessSession> {
    const matchedHistory = input.resumeId
      ? this.historySessions.find((s) => s.nativeSessionId === input.resumeId)
      : undefined
    const nativeSessionId = matchedHistory?.nativeSessionId ?? `${this.id}-thread-${++this.counter}`
    const cwd = matchedHistory?.cwd ?? input.cwd ?? ALPHA_DIR

    let settings: SessionSettings = {
      model: input.settings?.model ?? matchedHistory?.model ?? this.defaultModel.id,
      effort: input.settings?.effort ?? matchedHistory?.effort ?? 'low',
      values: {
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
        ...(input.settings?.values ?? {})
      }
    }

    const initialHistory: HistoryEntry[] = matchedHistory
      ? [
          {
            type: 'message',
            id: `${nativeSessionId}-u0`,
            role: 'user',
            content: [{ type: 'text', text: matchedHistory.preview }]
          },
          {
            type: 'tool',
            tool: {
              id: `${nativeSessionId}-t0`,
              kind: 'file_change',
              title: 'Edit index.ts',
              subtitle: 'src/index.ts',
              status: 'completed',
              detail: {
                kind: 'file_change',
                files: [
                  {
                    path: 'src/index.ts',
                    oldPath: null,
                    changeKind: 'edited',
                    added: 1,
                    removed: 1,
                    lineNumbersKnown: true,
                    truncated: false,
                    lines: [
                      { kind: 'del', text: 'old()', oldLineNumber: 1, newLineNumber: null },
                      { kind: 'add', text: 'new()', oldLineNumber: null, newLineNumber: 1 }
                    ]
                  }
                ]
              }
            }
          },
          {
            type: 'message',
            id: `${nativeSessionId}-a0`,
            role: 'assistant',
            content: [{ type: 'text', text: `Restored from ${matchedHistory.cwd}` }]
          }
        ]
      : []

    let activeTurnId: string | null = null
    let slowTimer: ReturnType<typeof setTimeout> | null = null
    let slowMessageId: string | null = null
    const pendingResolvers = new Map<string, (response: PromptResponse) => void>()

    const completeSlowTurn = (status: 'completed' | 'cancelled', suffix: string): void => {
      if (!activeTurnId) return
      if (slowTimer) {
        clearTimeout(slowTimer)
        slowTimer = null
      }
      if (slowMessageId) {
        sink.emit({
          type: 'message.delta',
          messageId: slowMessageId,
          channel: 'text',
          delta: suffix
        })
        sink.emit({
          type: 'message.completed',
          messageId: slowMessageId,
          role: 'assistant',
          content: [{ type: 'text', text: `working...${suffix}` }]
        })
        slowMessageId = null
      }
      const turnId = activeTurnId
      activeTurnId = null
      sink.emit({ type: 'activity.updated', activity: null })
      sink.emit({ type: 'turn.completed', turnId, status })
      sink.emit({ type: 'session.status', status: 'idle' })
    }

    const session: HarnessSession = {
      nativeSessionId,
      cwd,
      initialHistory,
      initialStatus: 'idle',
      getSettings: () => ({ ...settings, values: { ...settings.values } }),
      send: async (text: string) => {
        if (text.includes('fail-send')) {
          throw new Error('Simulated harness failure')
        }

        const userMsgId = randomUUID()
        sink.emit({ type: 'message.started', messageId: userMsgId, role: 'user' })
        sink.emit({
          type: 'message.completed',
          messageId: userMsgId,
          role: 'user',
          content: [{ type: 'text', text }]
        })

        if (activeTurnId && slowMessageId) {
          sink.emit({
            type: 'message.delta',
            messageId: slowMessageId,
            channel: 'text',
            delta: ` [steered: ${text}]`
          })
          return
        }

        const turnId = randomUUID()
        activeTurnId = turnId
        sink.emit({ type: 'turn.started', turnId })
        sink.emit({ type: 'session.status', status: 'running' })

        if (text.includes('think')) {
          const reasoningId = randomUUID()
          slowMessageId = reasoningId
          sink.emit({
            type: 'message.started',
            messageId: reasoningId,
            role: 'assistant',
            channel: 'reasoning'
          })
          sink.emit({
            type: 'activity.updated',
            activity: { kind: 'thinking', label: 'Analyzing architecture' }
          })
          sink.emit({
            type: 'message.delta',
            messageId: reasoningId,
            channel: 'reasoning',
            delta: '**Analyzing architecture**\nInspecting streaming pipeline'
          })
          slowTimer = setTimeout(() => completeSlowTurn('completed', ' done'), 20_000)
          return
        }

        if (text.includes('slow')) {
          slowMessageId = randomUUID()
          sink.emit({ type: 'message.started', messageId: slowMessageId, role: 'assistant' })
          sink.emit({ type: 'activity.updated', activity: { kind: 'responding', label: null } })
          sink.emit({
            type: 'message.delta',
            messageId: slowMessageId,
            channel: 'text',
            delta: 'working...'
          })
          slowTimer = setTimeout(() => completeSlowTurn('completed', ' done'), 20_000)
          return
        }

        if (text.includes('approve')) {
          const requestId = `approval-${randomUUID()}`
          sink.emit({
            type: 'request.opened',
            requestId,
            kind: 'approval',
            title: 'Run command',
            detail: 'npm run verify',
            questions: [
              {
                id: 'decision',
                text: 'Run command',
                options: [
                  { id: 'accept', label: 'Allow' },
                  { id: 'decline', label: 'Deny', tone: 'danger' }
                ]
              }
            ]
          })
          void new Promise<PromptResponse>((resolve) => {
            pendingResolvers.set(requestId, resolve)
          }).then((response) => {
            const decision = response.answers[0]?.optionId ?? 'cancel'
            const msgId = randomUUID()
            sink.emit({ type: 'message.started', messageId: msgId, role: 'assistant' })
            sink.emit({
              type: 'message.completed',
              messageId: msgId,
              role: 'assistant',
              content: [{ type: 'text', text: `Approval result: ${decision}` }]
            })
            activeTurnId = null
            sink.emit({ type: 'turn.completed', turnId, status: 'completed' })
            sink.emit({ type: 'session.status', status: 'idle' })
          })
          return
        }

        if (text.includes('question')) {
          const requestId = `question-${randomUUID()}`
          sink.emit({
            type: 'request.opened',
            requestId,
            kind: 'question',
            title: 'Choose mode',
            detail: null,
            questions: [
              {
                id: 'env',
                text: 'Select environment',
                options: [
                  { id: 'env:staging', label: 'staging' },
                  { id: 'env:prod', label: 'prod' }
                ]
              }
            ]
          })
          void new Promise<PromptResponse>((resolve) => {
            pendingResolvers.set(requestId, resolve)
          }).then((response) => {
            const answer = response.cancelled
              ? 'cancelled'
              : (response.answers[0]?.optionId ?? response.answers[0]?.text ?? 'none')
            const msgId = randomUUID()
            sink.emit({ type: 'message.started', messageId: msgId, role: 'assistant' })
            sink.emit({
              type: 'message.completed',
              messageId: msgId,
              role: 'assistant',
              content: [
                {
                  type: 'text',
                  text: response.cancelled ? 'Question cancelled' : `Question answer: ${answer}`
                }
              ]
            })
            activeTurnId = null
            sink.emit({ type: 'turn.completed', turnId, status: 'completed' })
            sink.emit({ type: 'session.status', status: 'idle' })
          })
          return
        }

        if (text.includes('plan task')) {
          const planTool: ToolCallData = {
            id: `plan:${turnId}`,
            kind: 'todo',
            title: 'Plan (2/2)',
            subtitle: 'Implementation checklist',
            status: 'completed',
            detail: {
              kind: 'todo',
              explanation: 'Implementation checklist',
              items: [
                { text: 'Inspect codebase', status: 'completed' },
                { text: 'Run verification', status: 'completed' }
              ]
            }
          }
          sink.emit({ type: 'tool.started', tool: { ...planTool, status: 'running' } })
          sink.emit({ type: 'tool.completed', tool: planTool })
          const msgId = randomUUID()
          sink.emit({ type: 'message.started', messageId: msgId, role: 'assistant' })
          sink.emit({
            type: 'message.completed',
            messageId: msgId,
            role: 'assistant',
            content: [{ type: 'text', text: 'Plan executed successfully.' }]
          })
          activeTurnId = null
          sink.emit({ type: 'turn.completed', turnId, status: 'completed' })
          sink.emit({ type: 'session.status', status: 'idle' })
          return
        }

        const msgId = randomUUID()
        const toolId = randomUUID()
        const toolStart: ToolCallData = {
          id: toolId,
          kind: 'command',
          title: 'echo ok',
          status: 'running',
          detail: { kind: 'command', command: 'echo ok' }
        }
        const toolDone: ToolCallData = {
          ...toolStart,
          status: 'completed',
          detail: { kind: 'command', command: 'echo ok', output: 'ok', exitCode: 0 }
        }
        sink.emit({ type: 'message.started', messageId: msgId, role: 'assistant' })
        sink.emit({
          type: 'message.delta',
          messageId: msgId,
          channel: 'reasoning',
          delta: 'Planning response...'
        })
        sink.emit({ type: 'tool.started', tool: toolStart })
        sink.emit({ type: 'tool.completed', tool: toolDone })
        const replyText = `Echo: ${text} | model=${settings.model} effort=${settings.effort} approval=${settings.values.approvalPolicy} sandbox=${settings.values.sandbox}`
        sink.emit({ type: 'message.delta', messageId: msgId, channel: 'text', delta: replyText })
        sink.emit({
          type: 'message.completed',
          messageId: msgId,
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'Planning response...' },
            { type: 'text', text: replyText }
          ]
        })
        sink.emit({
          type: 'usage.updated',
          usage: { contextTokens: 120, contextWindow: 1000 }
        })
        activeTurnId = null
        sink.emit({ type: 'turn.completed', turnId, status: 'completed' })
        sink.emit({ type: 'session.status', status: 'idle' })
      },
      interrupt: async () => {
        completeSlowTurn('cancelled', ' [interrupted]')
      },
      respond: async (requestId: string, response: PromptResponse) => {
        const resolver = pendingResolvers.get(requestId)
        if (!resolver) {
          throw new Error(`No pending request ${requestId}`)
        }
        pendingResolvers.delete(requestId)
        sink.emit({
          type: 'request.closed',
          requestId,
          outcome: response.cancelled ? 'cancelled' : 'answered'
        })
        resolver(response)
      },
      updateSettings: async (patch: SessionSettingsPatch) => {
        settings = {
          model: patch.model !== undefined ? patch.model : settings.model,
          effort: patch.effort !== undefined ? patch.effort : settings.effort,
          values: { ...settings.values, ...(patch.values ?? {}) }
        }
        sink.emit({ type: 'session.settings', settings })
        return settings
      },
      stop: async () => {
        if (slowTimer) clearTimeout(slowTimer)
        sink.emit({ type: 'session.ended', reason: 'stopped' })
      }
    }

    sink.emit({ type: 'session.started', harness: this.id, cwd, settings })
    return session
  }
}

const registry = new HarnessRegistry()
registry.register(
  new E2EHarnessAdapter({
    id: 'codex',
    name: 'Codex',
    version: '0.99.0-e2e',
    defaultModel: { id: 'model-alpha', name: 'Model Alpha' },
    historySessions: HISTORY_SESSIONS
  })
)
registry.register(
  new E2EHarnessAdapter({
    id: 'claude-code',
    name: 'Claude Code',
    version: '1.2.0-e2e',
    defaultModel: { id: 'claude-sonnet', name: 'Claude Sonnet' }
  })
)

const piFixture = createPiE2EFixture()
registry.register(piFixture.adapter)

const core = new SessionManager(registry)
const server = createShumiServer({
  core,
  workspaceBrowser: new LocalWorkspaceBrowser(),
  host: '127.0.0.1',
  port: 3411
})

const shutdown = (): void => {
  void server.stop().finally(() => {
    piFixture.cleanup()
    process.exit(0)
  })
}

server.start().catch(() => {
  piFixture.cleanup()
  process.exit(1)
})
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
