import { memo, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Streamdown,
  defaultComponents,
  type Components,
  type LinkSafetyConfig,
  type PluginConfig,
  type StreamdownTranslations
} from 'streamdown'
import { code } from '@streamdown/code'
import { createMathPlugin } from '@streamdown/math'
import { cjk } from '@streamdown/cjk'

import { cn } from '@/lib/utils'

const math = createMathPlugin({ singleDollarTextMath: true })

const plugins: PluginConfig = { code, math, cjk }

// External links are opened by the main process through setWindowOpenHandler.
const linkSafety: LinkSafetyConfig = { enabled: false }

const UNBOUNDED = Number.POSITIVE_INFINITY

const components: Components = {
  h1: ({ className, ...props }) => (
    <defaultComponents.h1
      {...props}
      className={cn('mb-1.5 mt-4 text-lg font-semibold tracking-tight', className)}
    />
  ),
  h2: ({ className, ...props }) => (
    <defaultComponents.h2
      {...props}
      className={cn('mb-1 mt-4 text-base font-semibold tracking-tight', className)}
    />
  ),
  h3: ({ className, ...props }) => (
    <defaultComponents.h3 {...props} className={cn('mb-1 mt-3 text-sm font-semibold', className)} />
  ),
  h4: ({ className, ...props }) => (
    <defaultComponents.h4 {...props} className={cn('mb-1 mt-3 text-sm font-semibold', className)} />
  ),
  h5: ({ className, ...props }) => (
    <defaultComponents.h5 {...props} className={cn('mb-1 mt-3 text-sm font-medium', className)} />
  ),
  h6: ({ className, ...props }) => (
    <defaultComponents.h6 {...props} className={cn('mb-1 mt-3 text-sm font-medium', className)} />
  ),
  inlineCode: ({ node: _node, ...props }) => {
    void _node
    return (
      <code
        {...props}
        className={cn(
          'rounded-sm border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-xs',
          props.className
        )}
      />
    )
  }
}

type MarkdownProps = {
  text: string
  streaming?: boolean
  className?: string
}

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  className
}: MarkdownProps): React.JSX.Element {
  const { t } = useTranslation()

  const remarkRehypeOptions = useMemo(
    () => ({
      footnoteLabel: t('markdown.footnoteLabel'),
      footnoteBackLabel: t('markdown.footnoteBackLabel')
    }),
    [t]
  )

  const translations = useMemo<Partial<StreamdownTranslations>>(
    () => ({
      close: t('markdown.close'),
      copied: t('markdown.copied'),
      copyCode: t('markdown.copyCode'),
      copyLink: t('markdown.copyLink'),
      copyTable: t('markdown.copyTable'),
      copyTableAsCsv: t('markdown.copyTableAsCsv'),
      copyTableAsMarkdown: t('markdown.copyTableAsMarkdown'),
      copyTableAsTsv: t('markdown.copyTableAsTsv'),
      downloadFile: t('markdown.downloadFile'),
      downloadImage: t('markdown.downloadImage'),
      downloadTable: t('markdown.downloadTable'),
      downloadTableAsCsv: t('markdown.downloadTableAsCsv'),
      downloadTableAsMarkdown: t('markdown.downloadTableAsMarkdown'),
      exitFullscreen: t('markdown.exitFullscreen'),
      imageNotAvailable: t('markdown.imageNotAvailable'),
      openLink: t('markdown.openLink'),
      resetView: t('markdown.resetView'),
      tableFormatCsv: t('markdown.tableFormatCsv'),
      tableFormatMarkdown: t('markdown.tableFormatMarkdown'),
      tableFormatTsv: t('markdown.tableFormatTsv'),
      viewFullscreen: t('markdown.viewFullscreen'),
      zoomIn: t('markdown.zoomIn'),
      zoomOut: t('markdown.zoomOut')
    }),
    [t]
  )

  return (
    <Streamdown
      data-slot="markdown"
      className={cn('select-text break-words text-sm leading-7', className)}
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      parseIncompleteMarkdown={streaming}
      caret="block"
      codeBlockMaxHeight={UNBOUNDED}
      tableMaxHeight={UNBOUNDED}
      plugins={plugins}
      components={components}
      remarkRehypeOptions={remarkRehypeOptions}
      translations={translations}
      linkSafety={linkSafety}
    >
      {text}
    </Streamdown>
  )
})
