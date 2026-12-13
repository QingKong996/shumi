import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Folder, Loader2, X } from 'lucide-react'
import { Dialog } from 'radix-ui'

import type { DirectoryEntry, DirectoryListing, HarnessSnapshot } from '@core/protocol'
import { HarnessIcon } from '@/components/harness-icon'
import { useShumiClient } from '@/context/shumi-client-context'
import { basenamePath, cn, normalizePathKey } from '@/lib/utils'

type NewSessionDialogProps = {
  open: boolean
  harnesses: HarnessSnapshot[]
  projectsByHarness: Map<string, string[]>
  initialHarnessId: string
  initialPath?: string | null
  onOpenChange: (open: boolean) => void
  onConfirm: (harnessId: string, cwd: string) => void
}

export function NewSessionDialog({
  open,
  harnesses,
  projectsByHarness,
  initialHarnessId,
  initialPath,
  onOpenChange,
  onConfirm
}: NewSessionDialogProps) {
  const client = useShumiClient()
  const [selectedHarness, setSelectedHarness] = useState(initialHarnessId)
  const [roots, setRoots] = useState<DirectoryEntry[]>([])
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const [pathInput, setPathInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const browseSeqRef = useRef(0)
  const userEditedPathRef = useRef(false)

  const browse = async (
    targetPath?: string,
    syncInput: 'always' | 'if-untouched' = 'always'
  ): Promise<void> => {
    const seq = ++browseSeqRef.current
    if (syncInput === 'always') {
      userEditedPathRef.current = false
    }
    setLoading(true)
    setError(null)
    try {
      const next = await client.listFsDir(targetPath)
      if (browseSeqRef.current !== seq) return
      setListing(next)
      if (syncInput === 'always' || !userEditedPathRef.current) {
        setPathInput(next.path)
      }
    } catch (err) {
      if (browseSeqRef.current !== seq) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (browseSeqRef.current === seq) {
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    if (!open) return
    setSelectedHarness(initialHarnessId)
    setPathInput(initialPath ?? '')
    userEditedPathRef.current = false
    void client
      .listFsRoots()
      .then(setRoots)
      .catch(() => setRoots([]))
    void browse(initialPath || undefined, 'if-untouched')
  }, [open, initialHarnessId, initialPath, client])

  const effectiveHarness =
    (selectedHarness && harnesses.some((h) => h.id === selectedHarness)
      ? selectedHarness
      : harnesses[0]?.id) ?? ''
  const savedProjects = projectsByHarness.get(effectiveHarness) ?? []
  const currentInputKey = pathInput.trim() ? normalizePathKey(pathInput.trim()) : ''

  const handleConfirm = (): void => {
    const targetPath = pathInput.trim() || listing?.path
    if (!targetPath || !effectiveHarness) return
    onConfirm(effectiveHarness, targetPath)
    onOpenChange(false)
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[82vh] w-[min(92vw,540px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[var(--shadow-floating)]">
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <Dialog.Title className="text-[13px] font-semibold">New session</Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                aria-label="Close"
              >
                <X className="size-3.5" />
              </button>
            </Dialog.Close>
          </div>

          <div className="flex flex-col gap-2.5 border-b border-border px-4 py-3">
            {harnesses.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="radiogroup"
                aria-label="Harness"
              >
                {harnesses.map((h) => {
                  const active = effectiveHarness === h.id
                  return (
                    <button
                      key={h.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setSelectedHarness(h.id)}
                      className={cn(
                        'flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors',
                        active
                          ? 'border-foreground/30 bg-accent font-medium text-foreground'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                      )}
                    >
                      <HarnessIcon
                        harnessId={h.id}
                        active={h.available && active}
                        className={cn('size-3.5', !h.available && 'opacity-45')}
                      />
                      <span>{h.name}</span>
                    </button>
                  )
                })}
              </div>
            )}

            {savedProjects.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {savedProjects.map((dir) => {
                  const active = currentInputKey === normalizePathKey(dir)
                  return (
                    <button
                      key={dir}
                      type="button"
                      title={dir}
                      onClick={() => {
                        setPathInput(dir)
                        void browse(dir)
                      }}
                      className={cn(
                        'flex h-6 items-center gap-1 rounded-md border px-2 text-2xs transition-colors',
                        active
                          ? 'border-foreground/30 bg-accent font-medium text-foreground'
                          : 'border-border/80 bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground'
                      )}
                    >
                      <Folder className="size-3 shrink-0 opacity-75" />
                      <span className="max-w-40 truncate">{basenamePath(dir)}</span>
                    </button>
                  )
                })}
              </div>
            )}

            <div className="flex gap-1.5">
              <input
                type="text"
                value={pathInput}
                onChange={(e) => {
                  userEditedPathRef.current = true
                  setPathInput(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void browse(pathInput)
                  }
                }}
                placeholder="/path/to/project"
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground outline-none focus:ring-1 focus:ring-ring"
              />
              <button
                type="button"
                onClick={() => void browse(pathInput)}
                className="rounded-md border border-border bg-secondary px-2.5 py-1.5 text-xs text-secondary-foreground hover:bg-accent"
              >
                Open
              </button>
            </div>

            {roots.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {roots.map((root) => (
                  <button
                    key={root.path}
                    type="button"
                    onClick={() => void browse(root.path)}
                    className="rounded-md bg-muted px-2 py-0.5 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {root.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
            {error && (
              <div className="mx-2 mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                {error}
              </div>
            )}

            {listing?.parent && (
              <button
                type="button"
                onClick={() => void browse(listing.parent!)}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ArrowUp className="size-3.5 shrink-0" />
                <span>..</span>
              </button>
            )}

            {loading ? (
              <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
              </div>
            ) : (
              listing?.entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void browse(entry.path)}
                  className="flex h-7 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] hover:bg-accent"
                >
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{entry.name}</span>
                </button>
              ))
            )}
          </div>

          <div className="flex items-center justify-end gap-1.5 border-t border-border px-4 py-2.5">
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Cancel
              </button>
            </Dialog.Close>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={(!pathInput.trim() && !listing?.path) || !effectiveHarness}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
            >
              Start
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
