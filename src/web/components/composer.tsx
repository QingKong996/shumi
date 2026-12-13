import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, Shield, Sparkles, Square } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'

import type {
  HarnessSnapshot,
  SessionSettings,
  SessionSettingsPatch,
  SessionStatus,
  TokenUsage
} from '@core/protocol'

type ComposerProps = {
  harness: HarnessSnapshot | null
  settings: SessionSettings
  status: SessionStatus
  usage: TokenUsage | null
  disabled: boolean
  sending?: boolean
  focusKey?: string | null
  onSend: (text: string) => Promise<boolean>
  onInterrupt: () => Promise<void>
  onUpdateSettings: (patch: SessionSettingsPatch) => Promise<void>
}

function SettingMenuTrigger({
  label,
  value,
  options,
  icon,
  onSelect,
  onReturnFocus
}: {
  label: string
  value: string | null
  options: Array<{ value: string; label: string }>
  icon?: React.ReactNode
  onSelect: (value: string) => void
  onReturnFocus?: () => void
}) {
  if (options.length === 0 && !value) {
    return null
  }

  const activeLabel = options.find((opt) => opt.value === value)?.label ?? value ?? '—'

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          disabled={options.length === 0}
          className="flex h-6.5 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          {icon}
          <span className="opacity-70">{label}</span>
          <span className="max-w-36 truncate font-medium text-foreground">{activeLabel}</span>
          {options.length > 0 && <ChevronDown className="size-3 opacity-60" />}
        </button>
      </DropdownMenu.Trigger>

      {options.length > 0 && (
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            side="top"
            sideOffset={6}
            onCloseAutoFocus={(event) => {
              if (!onReturnFocus) return
              event.preventDefault()
              onReturnFocus()
            }}
            className="scrollbar-sleek z-50 max-h-64 min-w-44 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[var(--shadow-floating)]"
          >
            {options.map((option) => (
              <DropdownMenu.Item
                key={option.value}
                onSelect={() => onSelect(option.value)}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs outline-none hover:bg-accent"
              >
                <span className="truncate">{option.label}</span>
                {option.value === value && <Check className="size-3.5 shrink-0" />}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      )}
    </DropdownMenu.Root>
  )
}

export function Composer({
  harness,
  settings,
  status,
  usage,
  disabled,
  sending = false,
  focusKey = null,
  onSend,
  onInterrupt,
  onUpdateSettings
}: ComposerProps) {
  const [text, setText] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const isRunning = status === 'running'

  const focusInput = (): void => {
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [text])

  useEffect(() => {
    if (disabled || !focusKey) return
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [focusKey, disabled])

  const modelOptions = useMemo(
    () => (harness?.models ?? []).map((m) => ({ value: m.id, label: m.name })),
    [harness?.models]
  )

  const currentModelInfo = useMemo(
    () => (harness?.models ?? []).find((m) => m.id === settings.model) ?? null,
    [harness?.models, settings.model]
  )

  const effortOptions = useMemo(
    () =>
      (currentModelInfo?.reasoningEfforts ?? []).map((level) => ({
        value: level,
        label: level
      })),
    [currentModelInfo]
  )

  const submit = async (): Promise<void> => {
    const trimmed = text.trim()
    if (!trimmed || disabled || sending) return
    setText('')
    requestAnimationFrame(() => textareaRef.current?.focus())
    const ok = await onSend(trimmed)
    if (!ok) {
      setText((current) => (current ? current : trimmed))
    }
  }

  const contextRatio =
    usage?.contextTokens && usage?.contextWindow
      ? `${Math.round((usage.contextTokens / usage.contextWindow) * 100)}%`
      : usage?.totalTokens
        ? `${usage.totalTokens.toLocaleString()} tok`
        : null

  return (
    <div className="px-5 pt-2 pb-4">
      <div className="mx-auto w-full max-w-[48rem]">
        <div className="flex flex-col rounded-2xl border border-chat-composer-border bg-chat-composer-surface shadow-xs transition-colors focus-within:border-ring/70">
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            disabled={disabled}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void submit()
              }
            }}
            placeholder={isRunning ? 'Steer...' : 'Message...'}
            className="scrollbar-sleek max-h-56 min-h-[46px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-[14px] leading-6 text-chat-foreground outline-none placeholder:text-muted-foreground disabled:opacity-50"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 pb-2.5">
            <div className="flex flex-wrap items-center gap-0.5">
              <SettingMenuTrigger
                label="Model"
                value={settings.model}
                options={modelOptions}
                icon={<Sparkles className="size-3 shrink-0" />}
                onReturnFocus={focusInput}
                onSelect={(modelId) => {
                  const chosen = harness?.models.find((m) => m.id === modelId)
                  const nextEffort =
                    chosen &&
                    settings.effort &&
                    chosen.reasoningEfforts.length > 0 &&
                    !chosen.reasoningEfforts.includes(settings.effort)
                      ? chosen.defaultReasoningEffort
                      : undefined
                  void onUpdateSettings({
                    model: modelId,
                    ...(nextEffort !== undefined ? { effort: nextEffort } : {})
                  })
                }}
              />

              <SettingMenuTrigger
                label="Effort"
                value={settings.effort}
                options={effortOptions}
                onReturnFocus={focusInput}
                onSelect={(effort) => void onUpdateSettings({ effort })}
              />

              {(harness?.settingFields ?? []).map((field) => (
                <SettingMenuTrigger
                  key={field.key}
                  label={field.label}
                  value={settings.values[field.key] ?? field.currentValue}
                  options={field.options}
                  icon={
                    field.group === 'security' ? <Shield className="size-3 shrink-0" /> : undefined
                  }
                  onReturnFocus={focusInput}
                  onSelect={(val) =>
                    void onUpdateSettings({
                      values: { [field.key]: val }
                    })
                  }
                />
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {contextRatio && (
                <span className="pr-1 font-mono text-2xs text-muted-foreground">
                  {contextRatio}
                </span>
              )}

              {isRunning && (
                <button
                  type="button"
                  onClick={() => void onInterrupt()}
                  title="Interrupt"
                  aria-label="Interrupt"
                  className="flex size-7 items-center justify-center rounded-md bg-destructive text-white transition-opacity hover:opacity-90"
                >
                  <Square className="size-3 fill-current" />
                </button>
              )}

              <button
                type="button"
                disabled={disabled || sending || !text.trim()}
                onClick={() => void submit()}
                title={isRunning ? 'Steer' : 'Send'}
                aria-label={isRunning ? 'Steer' : 'Send'}
                className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-25"
              >
                <ArrowUp className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
