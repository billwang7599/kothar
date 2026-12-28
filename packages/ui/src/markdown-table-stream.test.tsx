// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { describe, expect, test, vi } from 'vitest'

// Every character the Markdown parser reads, counted, so a test can tell work done again from work done once.
const read = vi.hoisted(() => ({ chars: 0 }))
vi.mock('remark-parse', async (importOriginal) => {
  const real = (await importOriginal<typeof import('remark-parse')>()).default as unknown as (this: { parser: (doc: string) => unknown }, ...args: unknown[]) => void
  return {
    default: function counted(this: { parser: (doc: string) => unknown }, ...args: unknown[]) {
      real.apply(this, args)
      const parser = this.parser
      this.parser = (doc: string) => {
        read.chars += doc.length
        return parser(doc)
      }
    },
  }
})

const { loadMath, loadTableStream, Markdown, tableRowsParsedCount } = await import('./markdown.tsx')
const { draftBlocks, withoutOpenMarks, withoutUndecided } = await import('./markdown-blocks.ts')
const { streamingTable } = await import('./markdown-table.ts')
// The streaming-table code loads late, on the first pipe a streaming reply has; these tests count its work, so it's in.
await loadTableStream()

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const wrap = (text: string, draft?: boolean) => (
  <LazyMotion features={domAnimation} strict>
    <Tooltip.Provider delayDuration={0}>
      <Markdown className="assistant" text={text} draft={draft} />
    </Tooltip.Provider>
  </LazyMotion>
)
// Drawn in a real React root, as the transcript draws it: the streamed text into one root, frame after frame, so React
// reuses what it drew before exactly as it does on screen.
function drawer() {
  const host = document.createElement('div')
  const root = createRoot(host)
  return {
    html(text: string, draft?: boolean) {
      act(() => root.render(wrap(text, draft)))
      // A cell aligned after it was first drawn has its attributes in another order, which draws the same.
      return host.innerHTML.replace(/(<t[hd]\b[^>]*) (data-cell="\w+") (style="[^"]*")/g, '$1 $3 $2')
    },
    done: () => act(() => root.unmount()),
  }
}
const html = (text: string, draft?: boolean) => {
  const once = drawer()
  const drawn = once.html(text, draft)
  once.done()
  return drawn
}

// What the old code drew for a streaming text: its blocks, the last without its open mark and undecided last line, each
// parsed whole. The new code must draw exactly what the whole parse of that draws.
const asStreamed = (text: string) => {
  const blocks = draftBlocks(text)
  blocks[blocks.length - 1] = withoutOpenMarks(withoutUndecided(blocks.at(-1)!))
  return blocks.join('')
}

const rows = (n: number, row = (i: number) => `| item ${i} | kind ${i % 7} | ${i * 13} KB |`) => Array.from({ length: n }, (_, i) => row(i)).join('\n')

// Tables as agents write them, each with something that could draw differently row by row than whole. `fast`: the
// streamed table is drawn row by row (the case this is for); the others must still draw right, parsed whole.
const TABLES: Record<string, { text: string; fast: boolean }> = {
  'alignment rows': { fast: true, text: 'Results:\n\n| Left | Centre | Right | None |\n|:---|:---:|---:|---|\n| a | b | c | d |\n| 1 | 22 | 333 | 4444 |\n\nDone.' },
  'a header with no body yet, then rows': { fast: true, text: '| a | b |\n| --- | --- |\n| 1 | 2 |' },
  'rows with fewer or more cells than the header': { fast: true, text: '| a | b | c |\n|---|---|---|\n| one |\n| 1 | 2 | 3 | 4 | 5 |\n| x | y |\n|\n| z |' },
  'escaped pipes and pipes in inline code': { fast: true, text: '| a | b |\n|---|---|\n| `x \\| y` | 2 |\n| x \\| y | `a|b` |\n| `p | q` | r |' },
  'links, bold, emphasis and <br>': {
    fast: true,
    text: '| What | Where |\n|---|---|\n| **bold** and *em* | [the docs](https://example.com) |\n| line one<br>line two | <br/> alone |\n| `code` and ~~gone~~ | https://example.com/auto |\n| **open bold | still open* |',
  },
  'file paths in cells': { fast: true, text: '| File | Note |\n|---|---|\n| packages/ui/src/markdown.tsx:12 | `src/a.ts` |\n| ~/x/y.md | plain |' },
  'inline math in cells': { fast: true, text: '| Formula | Cost |\n|---|---|\n| $x^2$ | $5 |\n| $a_1 + b$ | $10 and $20 |\n| \\(y\\) | none |' },
  'a table straight after a paragraph line': { fast: true, text: 'Results:\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |' },
  'a table in a list item': { fast: false, text: '- the list\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n  | 3 | 4 |\n- next item' },
  'a table in a quote': { fast: false, text: '> | a | b |\n> |---|---|\n> | 1 | 2 |\n> | 3 | 4 |\n\nAfter.' },
  'a table after a list item line, no blank line': { fast: false, text: '- item\n| a | b |\n|---|---|\n| 1 | 2 |' },
  'text straight after the table, no blank line': { fast: true, text: '| a | b |\n|---|---|\n| 1 | 2 |\nDone, and **this** joins the table.\n# Heading\n| 3 | 4 |' },
  'two tables in a row': { fast: true, text: '| a | b |\n|---|---|\n| 1 | 2 |\n\n| c | d | e |\n|:-:|---|--:|\n| 3 | 4 | 5 |\n| a | b | c |\n| d | e | f |' },
  'two tables with no blank line between': { fast: true, text: '| a | b |\n|---|---|\n| 1 | 2 |\n| c | d | e |\n|---|---|---|\n| 3 | 4 | 5 |' },
  'CRLF line ends': { fast: true, text: 'Here:\r\n\r\n| a | b |\r\n|:--|--:|\r\n| 1 | 2 |\r\n| 3 | 4 |\r\n\r\nDone.' },
  'no leading pipes': { fast: false, text: 'a | b\n--- | ---\n1 | 2\n3 | 4' },
  'a header made of one pipe line among others': { fast: false, text: '| not a header |\n| a | b |\n|---|---|\n| 1 | 2 |' },
  'a reference definition first': { fast: false, text: '[docs]: https://example.com\n\n| a | b |\n|---|---|\n| [docs] | 2 |\n| [docs][] | 3 |' },
  // Row by row until the footnote's definition arrives at the end; whole after.
  'a footnote': { fast: true, text: 'See the note.[^1]\n\n| a | b |\n|---|---|\n| x[^1] | 2 |\n\n[^1]: The note.' },
  'an HTML comment across blank lines': { fast: false, text: '<!-- a\n\nb -->\n\n| a | b |\n|---|---|\n| 1 | 2 |' },
  'display math elsewhere in the reply': { fast: true, text: '$$\na = b\n$$\n\n| a | b |\n|---|---|\n| $x$ | 2 |\n| 3 | 4 |' },
  'a longer table': { fast: true, text: `Here is the table:\n\n| Name | Kind | Size |\n|---|---|---|\n${rows(25)}\n\nDone.` },
}

const streamsLikeTheWhole = (text: string) => {
  // Every character, as it arrives, and the finished text.
  const streaming = drawer()
  for (let at = 1; at <= text.length; at++) {
    const shown = text.slice(0, at)
    expect(streaming.html(shown, true), JSON.stringify(shown)).toBe(html(asStreamed(shown)))
  }
  // The reply ends: the same root draws the final parse.
  expect(streaming.html(text)).toBe(html(text))
  streaming.done()
}

describe('a streaming table draws exactly as the whole text parsed at once, at every character', () => {
  for (const [name, { text, fast }] of Object.entries(TABLES)) {
    test(name, () => {
      const before = tableRowsParsedCount()
      streamsLikeTheWhole(text)
      // The case it's for is really drawn row by row, so the comparison above checks that path and not only the whole
      // parse it falls back to.
      if (fast) expect(tableRowsParsedCount()).toBeGreaterThan(before)
      else expect(tableRowsParsedCount()).toBe(before)
    })
  }

  test('inline math once KaTeX is in', async () => {
    await loadMath()
    streamsLikeTheWhole(TABLES['inline math in cells']!.text)
    streamsLikeTheWhole(TABLES['display math elsewhere in the reply']!.text)
  })
})

test('the parts of a streaming table: head, finished rows and the row being typed', () => {
  expect(streamingTable('Intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 |')).toEqual({
    head: 'Intro\n\n| a | b |\n|---|---|\n',
    header: '| a | b |',
    delimiter: '|---|---|',
    rows: ['| 1 | 2 |\n'],
    partial: '| 3 |',
  })
  // The delimiter row still being typed, a line that isn't a row, text after the table: parsed whole.
  expect(streamingTable('| a | b |\n|---|--')).toBeUndefined()
  expect(streamingTable('| a | b |\n|---|---|\n| 1 | 2 |\nDone')).toBeUndefined()
  expect(streamingTable('| a | b |\n|---|---|\n| 1 | 2 |\n\n')).toBeUndefined()
  expect(streamingTable('> | a |\n> |---|\n')).toBeUndefined()
  expect(streamingTable('[x]: https://example.com\n| a |\n|---|\n')).toBeUndefined()
})

test('a finished row is parsed once, however many rows come after it', () => {
  // A 120-row table streamed a character at a time: the old code parsed every row so far again on each one.
  const header = '| Name | Kind | Size | Owner | Notes |'
  const delimiter = '|---|---|---|---|---|'
  const body = rows(120, (i) => `| item ${i} | kind ${i % 7} | ${i * 13} KB | team ${i % 5} | keeps its place while streaming ${i} |`)
  const text = `Here is the table:\n\n${header}\n${delimiter}\n${body}`
  const longestRow = Math.max(...body.split('\n').map((line) => line.length))
  read.chars = 0
  const rowsBefore = tableRowsParsedCount()
  let frames = 0
  for (let at = 1; at <= text.length; at += 2) {
    renderToStaticMarkup(wrap(text.slice(0, at), true))
    frames++
  }
  // Each frame reads the row being typed under the header and delimiter rows, plus the short paragraph above (drawn
  // again here because every frame is a fresh render); a finished row once more. The old code read the whole table
  // so far on every frame: about 4,000 characters a frame on average here.
  const perFrame = header.length + delimiter.length + longestRow + 'Here is the table:\n\n'.length + 4
  expect(read.chars / frames).toBeLessThan(perFrame * 1.2)
  // Each row's own parses: once as each frame types it, then once when it's finished.
  expect(tableRowsParsedCount() - rowsBefore).toBeLessThan(frames + 121)
})

test('rows arriving keep the table, its finished rows and a selection in them as they were', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const text = `| a | b |\n|---|---|\n${rows(6, (i) => `| row ${i} | cell ${i} |`)}\n`
  act(() => root.render(wrap(text.slice(0, text.indexOf('| row 3')), true)))
  const table = host.querySelector('table')!
  const first = host.querySelector('tbody tr')!
  const cell = first.querySelector('td')!.firstChild!
  const selection = document.getSelection()!
  selection.setBaseAndExtent(cell, 1, cell, 4)
  for (let at = text.indexOf('| row 3'); at <= text.length; at++) act(() => root.render(wrap(text.slice(0, at), true)))
  expect(host.querySelectorAll('tbody tr')).toHaveLength(6)
  expect(host.querySelector('table')).toBe(table)
  expect(host.querySelector('tbody tr')).toBe(first)
  expect(selection.anchorNode).toBe(cell)
  expect(selection.toString()).toBe('ow ')
  // The edge fade stays on the one table.
  expect(table.className).toBe('edge-fade')
  // The reply ends: the final parse draws the same.
  const drawn = host.innerHTML
  act(() => root.render(wrap(text)))
  expect(host.innerHTML).toBe(drawn)
  act(() => root.unmount())
  host.remove()
})

test('each cell says how much it holds, which sets how narrow its column may get', () => {
  const long = 'Retries twice, then gives up and says so in the log'
  const cells = [...html(`| ms | Region |\n|---|---|\n| 210 ms | us-east-1 gateway |\n| **3** | ${long} |`).matchAll(/<t[hd]\b([^>]*)>/g)].map((m) => /data-cell="(\w+)"/.exec(m[1]!)?.[1])
  expect(cells).toEqual(['short', 'short', 'short', undefined, 'short', 'long'])
})
