// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { describe, expect, test } from 'vitest'
import { Markdown } from './markdown.tsx'
import { draftBlocks, withoutOpenMarks, withoutUndecided } from './markdown-blocks.ts'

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

// The text as a streaming reply shows it: the mark its last block opened and hasn't closed yet hidden (withoutOpenMarks),
// and what would change shape with the next characters held back (withoutUndecided).
const asStreamed = (text: string) => {
  const blocks = draftBlocks(text)
  blocks[blocks.length - 1] = withoutOpenMarks(withoutUndecided(blocks.at(-1)!))
  return blocks.join('')
}

describe('a streaming reply draws exactly as the whole text parsed at once', () => {
  for (const [name, reply] of Object.entries(REPLIES)) {
    test(name, () => {
      // Every few characters, as it arrives, and the finished text.
      for (let at = 1; at <= reply.length; at += 3) {
        const text = reply.slice(0, at)
        expect(html(text, true), JSON.stringify(text)).toBe(html(asStreamed(text)))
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

describe('a mark still open while a reply streams', () => {
  test('a trailing ** hides until its closer arrives, so no raw asterisks flash before the bold', () => {
    expect(withoutOpenMarks('This is **impor')).toBe('This is impor')
    expect(withoutOpenMarks('This is **important**')).toBe('This is **important**')
    expect(withoutOpenMarks('**Done** and **next st')).toBe('**Done** and next st')
    expect(withoutOpenMarks('Run `npm te')).toBe('Run npm te')
    expect(withoutOpenMarks('Run `npm test` then `lin')).toBe('Run `npm test` then lin')
    expect(withoutOpenMarks('A `**` in code stays')).toBe('A `**` in code stays')
    expect(withoutOpenMarks('It was *quite')).toBe('It was quite')
    expect(withoutOpenMarks('It was *quite* fine')).toBe('It was *quite* fine')
    expect(withoutOpenMarks('snake_case_name stays')).toBe('snake_case_name stays')
    expect(withoutOpenMarks('* a list item')).toBe('* a list item')
    expect(withoutOpenMarks('2 * 3 = 6')).toBe('2 * 3 = 6')
  })

  test('only the last paragraph is read, and code or math fences are left alone', () => {
    expect(withoutOpenMarks('First **para\n\nSecond **op')).toBe('First **para\n\nSecond op')
    expect(withoutOpenMarks('```ts\nconst a = **b\n')).toBe('```ts\nconst a = **b\n')
    expect(withoutOpenMarks('    indented **code')).toBe('    indented **code')
  })

  test('a streaming reply draws no raw ** before the bold, then the bold once it closes', () => {
    expect(html('Every row is **slow', true)).not.toContain('**')
    expect(html('Every row is **slow', true)).toContain('Every row is slow')
    expect(html('Every row is **slow**', true)).toContain('<strong>slow</strong>')
  })
})

describe('what would change shape with the next characters waits while a reply streams', () => {
  test('a line that is only a block’s mark waits for its first word', () => {
    expect(withoutUndecided('Intro\n\n#')).toBe('Intro\n\n')
    expect(withoutUndecided('Intro\n\n## ')).toBe('Intro\n\n')
    expect(withoutUndecided('Intro\n\n## What')).toBe('Intro\n\n## What')
    // A lone - under a paragraph would make that paragraph a heading until the item's words came.
    expect(withoutUndecided('A paragraph\n-')).toBe('A paragraph\n')
    expect(withoutUndecided('A paragraph\n- ')).toBe('A paragraph\n')
    expect(withoutUndecided('A paragraph\n- an item')).toBe('A paragraph\n- an item')
    expect(withoutUndecided('- a\n2.')).toBe('- a\n')
    expect(withoutUndecided('Quote:\n>')).toBe('Quote:\n')
    expect(withoutUndecided('Words\n``')).toBe('Words\n')
    // Mid-line, and lines with words, are never held.
    expect(withoutUndecided('It costs 5')).toBe('It costs 5')
    expect(withoutUndecided('A - B')).toBe('A - B')
  })

  test('a code fence waits until it’s known to hold one line or more, so it takes its shape once', () => {
    // The opening line, its language still arriving.
    expect(withoutUndecided('Run it:\n\n```s')).toBe('Run it:\n\n')
    expect(withoutUndecided('Run it:\n\n```sh\nnpm run d')).toBe('Run it:\n\n')
    expect(withoutUndecided('Run it:\n\n```sh\nnpm run dev\n')).toBe('Run it:\n\n')
    // Its closing ticks still arriving would read as a line of code.
    expect(withoutUndecided('Run it:\n\n```sh\nnpm run dev\n``')).toBe('Run it:\n\n')
    // Closed: one line, shown whole.
    expect(withoutUndecided('Run it:\n\n```sh\nnpm run dev\n```\n')).toBe('Run it:\n\n```sh\nnpm run dev\n```\n')
    // A second line has begun: more than one, shown as it grows, closing ticks still waiting.
    expect(withoutUndecided('```ts\nconst a = 1\nco')).toBe('```ts\nconst a = 1\nco')
    expect(withoutUndecided('```ts\nconst a = 1\nconst b = 2\n')).toBe('```ts\nconst a = 1\nconst b = 2\n')
    expect(withoutUndecided('```ts\nconst a = 1\nconst b = 2\n``')).toBe('```ts\nconst a = 1\nconst b = 2\n')
    // Inside code, marks are code.
    expect(withoutUndecided('```md\n# a\n-')).toBe('```md\n# a\n-')
  })
})
