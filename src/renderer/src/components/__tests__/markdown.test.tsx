import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import i18n from '@/i18n'
import { Markdown } from '../markdown'

function render(markdown: string, streaming = false): string {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <Markdown text={markdown} streaming={streaming} />
    </I18nextProvider>
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

describe('Markdown', () => {
  it('renders CJK emphasis that plain CommonMark would reject', () => {
    const html = render('中文**强调**：这些星号不会被识别**都是因为**这个句子。')

    expect(html).toContain('data-streamdown="strong">强调</span>')
    expect(html).toContain('data-streamdown="strong">都是因为</span>')
    expect(html).not.toContain('**')
  })

  it('renders inline math delimited by single dollars', () => {
    const html = render('勾股定理 $a^2 + b^2 = c^2$。')

    expect(html).toContain('class="katex"')
  })

  it('completes unterminated markdown while streaming', () => {
    const html = render('正在输出**流式粗体，尚未闭合', true)

    expect(html).toContain('data-streamdown="strong"')
    expect(html).not.toContain('**')
  })

  it('keeps unterminated markdown literal for committed content', () => {
    const html = render('输出**未闭合')

    expect(html).not.toContain('data-streamdown="strong"')
    expect(html).toContain('**')
  })

  it('renders tables and fenced code blocks', () => {
    const html = render('| A | B |\n| :-- | --: |\n| 1 | 2 |\n\n```ts\nconst n = 1;\n```')

    expect(html).toContain('<table')
    expect(html).toContain('data-language="ts"')
  })

  it('localizes footnote labels', () => {
    const html = render('脚注[^1]\n\n[^1]: 内容。')

    expect(html).toContain('脚注')
    expect(html).toContain('返回正文')
  })
})
