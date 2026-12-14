import { useState } from 'react'
import { HelpCircle, ShieldAlert } from 'lucide-react'

import type { PendingPromptRequest, PromptAnswer, PromptResponse } from '@core/protocol'
import { cn } from '@/lib/utils'

type PromptRequestCardProps = {
  request: PendingPromptRequest
  onRespond: (requestId: string, response: PromptResponse) => Promise<void>
}

export function PromptRequestCard({ request, onRespond }: PromptRequestCardProps) {
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({})
  const [textValues, setTextValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    for (const q of request.questions) {
      if (q.initialValue !== undefined) {
        initial[q.id] = q.initialValue
      }
    }
    return initial
  })
  const [submitting, setSubmitting] = useState(false)

  const isSingleApproval =
    request.kind === 'approval' && request.questions.length === 1 && !request.questions[0].allowText

  const submit = async (response: PromptResponse): Promise<void> => {
    setSubmitting(true)
    try {
      await onRespond(request.requestId, response)
    } finally {
      setSubmitting(false)
    }
  }

  const handleQuestionSubmit = async (): Promise<void> => {
    const answers: PromptAnswer[] = []
    for (const q of request.questions) {
      const optionId = selectedOptions[q.id]
      const text = textValues[q.id]?.trim()
      if (optionId) {
        answers.push({ questionId: q.id, optionId })
      } else if (text) {
        answers.push({ questionId: q.id, text })
      } else {
        return
      }
    }
    await submit({ answers })
  }

  const canSubmitQuestions = request.questions.every((q) =>
    Boolean(selectedOptions[q.id] || textValues[q.id]?.trim())
  )

  return (
    <div className="rounded-xl border border-agent-question/25 bg-card p-3.5 shadow-xs">
      <div className="flex items-center gap-2 text-[13px] font-medium text-card-foreground">
        {request.kind === 'approval' ? (
          <ShieldAlert className="size-4 shrink-0 text-agent-question" />
        ) : (
          <HelpCircle className="size-4 shrink-0 text-agent-question" />
        )}
        <span>{request.title}</span>
      </div>

      {request.detail && (
        <pre className="scrollbar-sleek mt-2 max-h-48 overflow-auto rounded-lg border border-border bg-chat-code-surface p-2.5 font-mono text-xs whitespace-pre-wrap break-all select-text text-chat-foreground">
          {request.detail}
        </pre>
      )}

      {isSingleApproval ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {request.questions[0].options.map((option, idx) => (
            <button
              key={option.id}
              type="button"
              disabled={submitting}
              onClick={() =>
                void submit({
                  answers: [{ questionId: request.questions[0].id, optionId: option.id }]
                })
              }
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
                option.tone === 'danger'
                  ? 'border border-destructive/30 text-destructive hover:bg-destructive/10'
                  : idx === 0
                    ? 'bg-primary text-primary-foreground hover:opacity-90'
                    : 'border border-border bg-secondary text-secondary-foreground hover:bg-accent'
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          {request.questions.map((question) => (
            <div key={question.id} className="flex flex-col gap-1.5">
              <div className="text-[13px] text-card-foreground">{question.text}</div>
              {question.options.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {question.options.map((option) => {
                    const selected = selectedOptions[question.id] === option.id
                    return (
                      <button
                        key={option.id}
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setSelectedOptions((prev) => ({ ...prev, [question.id]: option.id }))
                          setTextValues((prev) => ({ ...prev, [question.id]: '' }))
                        }}
                        className={cn(
                          'rounded-md border px-2.5 py-1 text-xs transition-colors',
                          selected
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-border bg-background text-foreground hover:bg-accent'
                        )}
                      >
                        {option.label}
                      </button>
                    )
                  })}
                </div>
              )}
              {question.allowText &&
                (question.multiline ? (
                  <textarea
                    rows={4}
                    value={textValues[question.id] ?? ''}
                    onChange={(e) => {
                      setTextValues((prev) => ({ ...prev, [question.id]: e.target.value }))
                      if (e.target.value) {
                        setSelectedOptions((prev) => {
                          const copy = { ...prev }
                          delete copy[question.id]
                          return copy
                        })
                      }
                    }}
                    placeholder={question.placeholder ?? ''}
                    className="scrollbar-sleek rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:ring-1 focus:ring-ring"
                  />
                ) : (
                  <input
                    type="text"
                    value={textValues[question.id] ?? ''}
                    onChange={(e) => {
                      setTextValues((prev) => ({ ...prev, [question.id]: e.target.value }))
                      if (e.target.value) {
                        setSelectedOptions((prev) => {
                          const copy = { ...prev }
                          delete copy[question.id]
                          return copy
                        })
                      }
                    }}
                    placeholder={question.placeholder ?? ''}
                    className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-1 focus:ring-ring"
                  />
                ))}
            </div>
          ))}

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submit({ answers: [], cancelled: true })}
              className="rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting || !canSubmitQuestions}
              onClick={() => void handleQuestionSubmit()}
              className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
            >
              Submit
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
