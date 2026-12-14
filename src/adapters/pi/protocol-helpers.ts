import type {
  HarnessModelOption,
  MessageContentPart,
  SessionSettings,
  SettingFieldDescriptor,
  TokenUsage
} from '../../core'
import type { PiJsonRecord } from './rpc-transport'

export const PI_STEERING_MODE_KEY = 'steeringMode'

const EXTENDED_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

export type PiThinkingLevel = (typeof EXTENDED_THINKING_LEVELS)[number]

const THINKING_LEVEL_SET = new Set<string>(EXTENDED_THINKING_LEVELS)

export const PI_STEERING_MODES = ['one-at-a-time', 'all'] as const
export type PiSteeringMode = (typeof PI_STEERING_MODES)[number]

const STEERING_MODE_LABELS: Record<PiSteeringMode, string> = {
  'one-at-a-time': 'One at a time',
  all: 'All'
}

export function isRecord(value: unknown): value is PiJsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readRecord(value: unknown): PiJsonRecord {
  return isRecord(value) ? value : {}
}

export function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

export function isPiThinkingLevel(value: string | null | undefined): value is PiThinkingLevel {
  return typeof value === 'string' && THINKING_LEVEL_SET.has(value)
}

export function isPiSteeringMode(value: string | null | undefined): value is PiSteeringMode {
  return value === 'one-at-a-time' || value === 'all'
}

export function formatPiModelId(provider: string | null, modelId: string | null): string | null {
  if (!modelId) return null
  return provider ? `${provider}/${modelId}` : modelId
}

export function parsePiModelId(
  composite: string | null | undefined
): { provider: string; modelId: string } | null {
  if (!composite) return null
  const trimmed = composite.trim()
  const slashIndex = trimmed.indexOf('/')
  if (slashIndex <= 0 || slashIndex === trimmed.length - 1) {
    return null
  }
  return {
    provider: trimmed.slice(0, slashIndex),
    modelId: trimmed.slice(slashIndex + 1)
  }
}

export function extractPiModelRef(model: unknown): {
  id: string
  provider: string
  modelId: string
  name: string
  contextWindow?: number
} | null {
  if (!isRecord(model)) return null
  const provider = readString(model.provider)
  const modelId = readString(model.id)
  if (!provider || !modelId) return null
  return {
    id: `${provider}/${modelId}`,
    provider,
    modelId,
    name: readString(model.name) ?? modelId,
    contextWindow: readNumber(model.contextWindow)
  }
}

export function getPiModelThinkingLevels(model: unknown): PiThinkingLevel[] {
  if (!isRecord(model) || model.reasoning !== true) {
    return ['off']
  }

  const levelMap = isRecord(model.thinkingLevelMap) ? model.thinkingLevelMap : null
  return EXTENDED_THINKING_LEVELS.filter((level) => {
    const mapped = levelMap ? levelMap[level] : undefined
    if (mapped === null) return false
    if (level === 'xhigh' || level === 'max') return mapped !== undefined
    return true
  })
}

export function buildPiModelOptions(
  rawModels: unknown,
  currentModel: unknown,
  currentThinkingLevel: string | null,
  currentAvailableLevels?: string[] | null
): HarnessModelOption[] {
  if (!Array.isArray(rawModels)) return []

  const currentRef = extractPiModelRef(currentModel)
  const parsed: Array<{
    ref: NonNullable<ReturnType<typeof extractPiModelRef>>
    raw: PiJsonRecord
  }> = []
  const seen = new Set<string>()
  const nameCounts = new Map<string, number>()

  for (const item of rawModels) {
    if (!isRecord(item)) continue
    const ref = extractPiModelRef(item)
    if (!ref || seen.has(ref.id)) continue
    seen.add(ref.id)
    parsed.push({ ref, raw: item })
    nameCounts.set(ref.name, (nameCounts.get(ref.name) ?? 0) + 1)
  }

  return parsed.map(({ ref, raw }) => {
    const isDefault = currentRef !== null && ref.id === currentRef.id
    const derivedLevels = getPiModelThinkingLevels(raw)
    const reasoningEfforts =
      isDefault && currentAvailableLevels && currentAvailableLevels.length > 0
        ? [...new Set(currentAvailableLevels.filter((level) => isPiThinkingLevel(level)))]
        : derivedLevels

    const defaultReasoningEffort =
      isDefault &&
      isPiThinkingLevel(currentThinkingLevel) &&
      reasoningEfforts.includes(currentThinkingLevel)
        ? currentThinkingLevel
        : (reasoningEfforts[0] ?? null)

    const displayName =
      (nameCounts.get(ref.name) ?? 0) > 1 ? `${ref.name} (${ref.provider})` : ref.name

    return {
      id: ref.id,
      name: displayName,
      description: ref.provider,
      reasoningEfforts,
      defaultReasoningEffort,
      isDefault
    }
  })
}

export function buildPiSessionSettings(params: {
  model: string | null
  effort: string | null
  steeringMode: string | null
}): SessionSettings {
  return {
    model: params.model,
    effort: params.effort,
    values: {
      [PI_STEERING_MODE_KEY]: params.steeringMode
    }
  }
}

export function buildPiSettingFields(steeringMode: string | null): SettingFieldDescriptor[] {
  return [
    {
      key: PI_STEERING_MODE_KEY,
      label: 'Steering',
      group: 'general',
      options: PI_STEERING_MODES.map((value) => ({
        value,
        label: STEERING_MODE_LABELS[value]
      })),
      currentValue: isPiSteeringMode(steeringMode) ? steeringMode : null
    }
  ]
}

export function extractPiUsage(usageRaw: unknown, contextWindow?: number): TokenUsage | null {
  if (!isRecord(usageRaw)) return null

  const inputTokens = readNumber(usageRaw.input)
  const outputTokens = readNumber(usageRaw.output)
  const totalTokens = readNumber(usageRaw.totalTokens) ?? readNumber(usageRaw.total)
  const cacheRead = readNumber(usageRaw.cacheRead) ?? 0
  const cacheWrite = readNumber(usageRaw.cacheWrite) ?? 0

  const contextTokens =
    inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + outputTokens + cacheRead + cacheWrite
      : totalTokens

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    contextWindow === undefined
  ) {
    return null
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(contextTokens !== undefined && contextTokens > 0 ? { contextTokens } : {}),
    ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {})
  }
}

export function extractPiStatsUsage(statsRaw: unknown): TokenUsage | null {
  if (!isRecord(statsRaw)) return null
  const tokens = readRecord(statsRaw.tokens)
  const contextUsage = readRecord(statsRaw.contextUsage)

  const inputTokens = readNumber(tokens.input)
  const outputTokens = readNumber(tokens.output)
  const totalTokens = readNumber(tokens.total)
  const contextTokens = readNumber(contextUsage.tokens)
  const contextWindow = readNumber(contextUsage.contextWindow)

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    contextTokens === undefined &&
    contextWindow === undefined
  ) {
    return null
  }

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {})
  }
}

export function extractPiContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  const chunks: string[] = []
  for (const part of content) {
    if (!isRecord(part)) continue
    if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
      chunks.push(part.text)
    } else if (part.type === 'image') {
      chunks.push('[image]')
    }
  }
  return chunks.join('\n')
}

export function extractPiMessageParts(content: unknown): MessageContentPart[] {
  if (typeof content === 'string') {
    return content.length > 0 ? [{ type: 'text', text: content }] : []
  }
  if (!Array.isArray(content)) return []

  const parts: MessageContentPart[] = []
  for (const block of content) {
    if (!isRecord(block)) continue
    if (
      block.type === 'thinking' &&
      typeof block.thinking === 'string' &&
      block.thinking.length > 0
    ) {
      parts.push({ type: 'reasoning', text: block.thinking })
    } else if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      parts.push({ type: 'text', text: block.text })
    }
  }
  return parts
}
