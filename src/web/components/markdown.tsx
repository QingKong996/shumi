import { memo } from 'react'
import { cjk } from '@streamdown/cjk'
import { code } from '@streamdown/code'
import { math } from '@streamdown/math'
import { Streamdown } from 'streamdown'

import { cn } from '@/lib/utils'

const plugins = { cjk, code, math }

type MarkdownProps = {
  content: string
  streaming?: boolean
  compact?: boolean
}

export const Markdown = memo(function Markdown({
  content,
  streaming = false,
  compact = false
}: MarkdownProps) {
  return (
    <div
      className={cn(
        'max-w-none select-text break-words text-chat-foreground [&_a]:underline [&_a]:underline-offset-2 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-chat-foreground-faint [&_hr]:my-4 [&_hr]:border-border',
        compact
          ? 'text-xs leading-5 text-chat-foreground-faint [&_p]:my-1 [&_ul]:my-1 [&_ol]:my-1 [&_strong]:font-semibold [&_strong]:text-chat-foreground'
          : 'text-[14px] leading-[1.65] [&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-[15px] [&_h2]:font-semibold [&_h3]:mt-3.5 [&_h3]:mb-1 [&_h3]:text-[14px] [&_h3]:font-semibold [&_p]:my-2.5 [&_ul]:my-2 [&_ol]:my-2 [&_li]:my-0.5 [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-chat-code-surface [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12.5px]'
      )}
    >
      <Streamdown
        plugins={plugins}
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
      >
        {content}
      </Streamdown>
    </div>
  )
})
