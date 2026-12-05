// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { describe, expect, test } from 'vitest'
import { Markdown } from './markdown.tsx'
import { draftBlocks } from './markdown-blocks.ts'

const html = (text: string, draft?: boolean) =>
  renderToStaticMarkup(
    <LazyMotion features={domAnimation} strict>
      <Tooltip.Provider delayDuration={0}>
        <Markdown className="assistant" text={text} draft={draft} />
      </Tooltip.Provider>
    </LazyMotion>,
  )

// Replies as agents write them, each with something a careless cut would break.
const REPLIES: Record<string, string> = {
  'code fences with blank lines inside': [
    'Here is the change:',
    '',
    '```ts',
    'const a = 1',
    '',
    'const b = 2',
    '',
    '```',
    '',
    'And a tilde fence:',
    '',
    '~~~',
    'x',
    '',
    '```',
    'still code',
    '~~~',
    '',
    'Done.',
  ].join('\n'),
  'lists, tight and loose, with paragraphs and code inside items': [
    '- one',
    '- two',
    '',
    '- three, which makes the list loose',
    '',
    '  a paragraph inside item three',
    '',
    '      indented code in the item',
    '',
    '1. first',
    '2. second',
    '',
    '3. third',
    '',
    'After the list.',
    '',
    '* star item',
    '',
    '* * *',
    '',
    'End.',
  ].join('\n'),
  'tables': [
    'Results:',
    '',
    '| Case | Before | After |',
    '|---|---:|:---:|',
    '| idle | 383 ms | 0 ms |',
    '| stream | 13 | 4 |',
    '',
    'A second table:',
    '',
    '| a | b |',
    '|---|---|',
    '| `x \\| y` | 2 |',
    '',
    'Fin.',
  ].join('\n'),
  'headings, quotes, rules and setext': [
    '# Title',
    '',
    '> quoted',
    '',
    '> another quote',
    '',
    'Setext heading',
    '==============',
    '',
    '---',
    '',
    'Paragraph with **bold** and a [link](https://example.com).',
  ].join('\n'),
  'reference links and footnotes reach across blank lines': [
    'See [the docs][docs] and a note.[^1]',
    '',
    'More text.',
    '',
    '[docs]: https://example.com',
    '',
    '[^1]: The note.',
  ].join('\n'),
  'math, inline and display': [
    'Costs $5 and $10, while $x^2$ is math.',
    '',
    '$$',
    'a = b',
    '',
    'c = d',
    '$$',
    '',
    'Also \\[ e = mc^2 \\] and $$y$$ inline.',
    '',
    'End.',
  ].join('\n'),
  'raw html across blank lines': ['Before', '', '<!-- a comment', '', 'still in it -->', '', 'After <br> it.'].join('\n'),
  'indented code after a blank line': ['Text:', '', '    code one', '', '    code two', '', 'Text again.'].join('\n'),
}

describe('a streaming reply draws exactly as the whole text parsed at once', () => {
  for (const [name, reply] of Object.entries(REPLIES)) {
    test(name, () => {
      // Every few characters, as it arrives, and the finished text.
      for (let at = 1; at <= reply.length; at += 3) {
        const text = reply.slice(0, at)
        expect(html(text, true), JSON.stringify(text)).toBe(html(text))
      }
      expect(html(reply, true)).toBe(html(reply))
    })
  }
})

test('blocks joined are the text, and a reply is cut where blank lines end blocks for good', () => {
  for (const reply of Object.values(REPLIES)) expect(draftBlocks(reply).join('')).toBe(reply)
  expect(draftBlocks(REPLIES['tables']!).length).toBe(5)
  expect(draftBlocks(REPLIES['code fences with blank lines inside']!)).toHaveLength(5)
  // A list's next item, an indented line and anything after a definition never start a block.
  expect(draftBlocks('- a\n\n- b\n\n  more\n\nend')).toEqual(['- a\n\n- b\n\n  more\n\n', 'end'])
  expect(draftBlocks(REPLIES['reference links and footnotes reach across blank lines']!)).toHaveLength(1)
})
