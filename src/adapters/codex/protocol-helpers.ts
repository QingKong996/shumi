import type { SessionSettings, SettingChoice, SettingFieldDescriptor } from '../../core/protocol'
import type { JsonlRecord, JsonlRpcCodec, JsonlRpcRequester, JsonlRpcTransport } from './jsonl-rpc'

export const CODEX_APPROVAL_KEY = 'approvalPolicy'
export const CODEX_SANDBOX_KEY = 'sandbox'

const ALL_APPROVAL_CHOICES: readonly SettingChoice[] = [
  { value: 'untrusted', label: 'Untrusted' },
  { value: 'on-request', label: 'On Request' },
  { value: 'never', label: 'Never' }
]

const ALL_SANDBOX_CHOICES: readonly SettingChoice[] = [
  { value: 'read-only', label: 'Read Only' },
  { value: 'workspace-write', label: 'Workspace Write' },
  { value: 'danger-full-access', label: 'Full Access' }
]

export const CODEX_CODEC: JsonlRpcCodec = {
  encodeRequest(id, method, params) {
    const numericId = Number(id)
    return {
      id: Number.isSafeInteger(numericId) ? numericId : id,
      method,
      ...(params === undefined ? {} : { params })
    }
  },
  decodeReply(record) {
    if (typeof record.id !== 'string' && typeof record.id !== 'number') {
      return null
    }
    if (isRecord(record.error)) {
      return {
        id: record.id,
        error: {
          code: readNumber(record.error.code) ?? -32000,
          message: readString(record.error.message) ?? 'Codex app-server request failed'
        }
      }
    }
    return 'result' in record ? { id: record.id, result: record.result } : null
  }
}

export async function initializeCodexAppServer(
  requester: JsonlRpcRequester,
  transport: JsonlRpcTransport
): Promise<void> {
  await requester.request(
    'initialize',
    {
      clientInfo: {
        name: 'shumi',
        title: 'Shumi',
        version: '0.1.0'
      },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        mcpServerOpenaiFormElicitation: false,
        extensions: {
          'openai/standard-form-input': {}
        }
      }
    },
    { timeoutMs: 15_000 }
  )
  transport.send({ method: 'initialized' })
}

export function parseApprovalPolicy(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (isRecord(value) && 'granular' in value) {
    return 'granular'
  }
  return null
}

export function parseSandboxValue(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value
  }
  if (!isRecord(value)) {
    return null
  }
  const type = readString(value.type)
  if (type === 'readOnly') return 'read-only'
  if (type === 'workspaceWrite') return 'workspace-write'
  if (type === 'dangerFullAccess') return 'danger-full-access'
  if (type === 'externalSandbox') return 'external-sandbox'
  return type
}

export function sandboxModeToTurnPolicy(mode: string): JsonlRecord | null {
  if (mode === 'danger-full-access') {
    return { type: 'dangerFullAccess' }
  }
  if (mode === 'read-only') {
    return { type: 'readOnly', networkAccess: false }
  }
  if (mode === 'workspace-write') {
    return {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false
    }
  }
  return null
}

export function isWritableApprovalPolicy(value: string | null | undefined): value is string {
  return value === 'untrusted' || value === 'on-request' || value === 'never'
}

export function isWritableSandboxMode(value: string | null | undefined): value is string {
  return value === 'read-only' || value === 'workspace-write' || value === 'danger-full-access'
}

function dedupeChoices(choices: SettingChoice[]): SettingChoice[] {
  const seen = new Set<string>()
  const result: SettingChoice[] = []
  for (const choice of choices) {
    if (seen.has(choice.value)) continue
    seen.add(choice.value)
    result.push(choice)
  }
  return result
}

function choiceLabel(value: string, catalog: readonly SettingChoice[]): string {
  return catalog.find((entry) => entry.value === value)?.label ?? value
}

export function buildCodexSettingFields(params: {
  approvalPolicy: string | null
  sandbox: string | null
  allowedApprovalPolicies?: unknown[] | null
  allowedSandboxModes?: unknown[] | null
}): SettingFieldDescriptor[] {
  const approvalOptions =
    Array.isArray(params.allowedApprovalPolicies) && params.allowedApprovalPolicies.length > 0
      ? params.allowedApprovalPolicies
          .map((item) => parseApprovalPolicy(item))
          .filter((item): item is string => item !== null)
          .map((value) => ({ value, label: choiceLabel(value, ALL_APPROVAL_CHOICES) }))
      : [...ALL_APPROVAL_CHOICES]

  if (
    params.approvalPolicy &&
    !approvalOptions.some((option) => option.value === params.approvalPolicy)
  ) {
    approvalOptions.unshift({
      value: params.approvalPolicy,
      label: choiceLabel(params.approvalPolicy, ALL_APPROVAL_CHOICES)
    })
  }

  const sandboxOptions =
    Array.isArray(params.allowedSandboxModes) && params.allowedSandboxModes.length > 0
      ? params.allowedSandboxModes
          .map((item) => parseSandboxValue(item))
          .filter((item): item is string => item !== null)
          .map((value) => ({ value, label: choiceLabel(value, ALL_SANDBOX_CHOICES) }))
      : [...ALL_SANDBOX_CHOICES]

  if (params.sandbox && !sandboxOptions.some((option) => option.value === params.sandbox)) {
    sandboxOptions.unshift({
      value: params.sandbox,
      label: choiceLabel(params.sandbox, ALL_SANDBOX_CHOICES)
    })
  }

  return [
    {
      key: CODEX_APPROVAL_KEY,
      label: 'Approval',
      group: 'security',
      options: dedupeChoices(approvalOptions),
      currentValue: params.approvalPolicy
    },
    {
      key: CODEX_SANDBOX_KEY,
      label: 'Sandbox',
      group: 'security',
      options: dedupeChoices(sandboxOptions),
      currentValue: params.sandbox
    }
  ]
}

export function buildCodexSessionSettings(params: {
  model: string | null
  effort: string | null
  approvalPolicy: string | null
  sandbox: string | null
}): SessionSettings {
  return {
    model: params.model,
    effort: params.effort,
    values: {
      [CODEX_APPROVAL_KEY]: params.approvalPolicy,
      [CODEX_SANDBOX_KEY]: params.sandbox
    }
  }
}

export function isRecord(value: unknown): value is JsonlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readRecord(value: unknown): JsonlRecord {
  return isRecord(value) ? value : {}
}

export function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
