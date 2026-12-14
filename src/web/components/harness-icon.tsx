import { Bot } from 'lucide-react'

import claudeColor from '@lobehub/icons-static-svg/icons/claude-color.svg'
import claudeMono from '@lobehub/icons-static-svg/icons/claude.svg'
import claudeCodeColor from '@lobehub/icons-static-svg/icons/claudecode-color.svg'
import claudeCodeMono from '@lobehub/icons-static-svg/icons/claudecode.svg'
import codexColor from '@lobehub/icons-static-svg/icons/codex-color.svg'
import codexMono from '@lobehub/icons-static-svg/icons/codex.svg'
import copilotColor from '@lobehub/icons-static-svg/icons/copilot-color.svg'
import copilotMono from '@lobehub/icons-static-svg/icons/copilot.svg'
import cursorMono from '@lobehub/icons-static-svg/icons/cursor.svg'
import deepseekColor from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import deepseekMono from '@lobehub/icons-static-svg/icons/deepseek.svg'
import geminiColor from '@lobehub/icons-static-svg/icons/gemini-color.svg'
import geminiMono from '@lobehub/icons-static-svg/icons/gemini.svg'
import geminiCliColor from '@lobehub/icons-static-svg/icons/geminicli-color.svg'
import geminiCliMono from '@lobehub/icons-static-svg/icons/geminicli.svg'
import ollamaMono from '@lobehub/icons-static-svg/icons/ollama.svg'
import openaiMono from '@lobehub/icons-static-svg/icons/openai.svg'
import opencodeMono from '@lobehub/icons-static-svg/icons/opencode.svg'
import piMono from '@lobehub/icons-static-svg/icons/pi.svg'
import qwenColor from '@lobehub/icons-static-svg/icons/qwen-color.svg'
import qwenMono from '@lobehub/icons-static-svg/icons/qwen.svg'

import { cn } from '@/lib/utils'

type ProviderIconAsset = {
  mono: string
  color?: string
}

const PROVIDER_ICONS: Record<string, ProviderIconAsset> = {
  codex: { mono: codexMono, color: codexColor },
  claudecode: { mono: claudeCodeMono, color: claudeCodeColor },
  claude: { mono: claudeMono, color: claudeColor },
  anthropic: { mono: claudeMono, color: claudeColor },
  geminicli: { mono: geminiCliMono, color: geminiCliColor },
  gemini: { mono: geminiMono, color: geminiColor },
  openai: { mono: openaiMono },
  opencode: { mono: opencodeMono },
  pi: { mono: piMono },
  cursor: { mono: cursorMono },
  copilot: { mono: copilotMono, color: copilotColor },
  githubcopilot: { mono: copilotMono, color: copilotColor },
  deepseek: { mono: deepseekMono, color: deepseekColor },
  qwen: { mono: qwenMono, color: qwenColor },
  ollama: { mono: ollamaMono }
}

function resolveProviderIcon(harnessId: string): ProviderIconAsset | null {
  const normalized = harnessId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  if (!normalized) return null
  if (PROVIDER_ICONS[normalized]) return PROVIDER_ICONS[normalized]
  if (normalized.includes('codex')) return PROVIDER_ICONS.codex
  if (normalized.includes('claudecode')) return PROVIDER_ICONS.claudecode
  if (normalized.includes('claude')) return PROVIDER_ICONS.claude
  if (normalized.includes('geminicli')) return PROVIDER_ICONS.geminicli
  if (normalized.includes('gemini')) return PROVIDER_ICONS.gemini
  if (normalized.includes('copilot')) return PROVIDER_ICONS.copilot
  if (normalized.includes('opencode')) return PROVIDER_ICONS.opencode
  if (normalized.includes('cursor')) return PROVIDER_ICONS.cursor
  if (normalized.includes('openai')) return PROVIDER_ICONS.openai
  if (normalized.includes('deepseek')) return PROVIDER_ICONS.deepseek
  if (normalized.includes('qwen')) return PROVIDER_ICONS.qwen
  if (normalized.includes('ollama')) return PROVIDER_ICONS.ollama
  return null
}

type HarnessIconProps = {
  harnessId: string
  active?: boolean
  className?: string
}

export function HarnessIcon({ harnessId, active = false, className }: HarnessIconProps) {
  const asset = resolveProviderIcon(harnessId)
  if (!asset) {
    return (
      <Bot
        aria-hidden="true"
        data-harness-icon={harnessId}
        data-variant={active ? 'color' : 'mono'}
        className={cn('size-4 shrink-0', className)}
      />
    )
  }

  if (active && asset.color) {
    return (
      <img
        src={asset.color}
        alt=""
        aria-hidden="true"
        draggable={false}
        data-harness-icon={harnessId}
        data-variant="color"
        className={cn('size-4 shrink-0 object-contain', className)}
      />
    )
  }

  const maskUrl = `url(${JSON.stringify(asset.mono)})`
  return (
    <span
      aria-hidden="true"
      data-harness-icon={harnessId}
      data-variant="mono"
      className={cn('inline-block size-4 shrink-0 bg-current', className)}
      style={{
        maskImage: maskUrl,
        WebkitMaskImage: maskUrl,
        maskRepeat: 'no-repeat',
        WebkitMaskRepeat: 'no-repeat',
        maskPosition: 'center',
        WebkitMaskPosition: 'center',
        maskSize: 'contain',
        WebkitMaskSize: 'contain'
      }}
    />
  )
}
