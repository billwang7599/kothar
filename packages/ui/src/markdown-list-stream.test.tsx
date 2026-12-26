// @vitest-environment jsdom
// A long list still streaming is drawn item by item (markdown-list.ts); it must draw exactly what the whole parse draws.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { describe, expect, test, vi } from 'vitest'

// Every character the Markdown parser reads, counted.
const read = vi.hoisted(() => ({ chars: 0 }))
vi.mock('remark-parse', async (importOriginal) => {
  const real = (await importOriginal<typeof import('remark-parse')>()).default as unknown as (this: { parser: (doc: string) => unknown }, ...args: unknown[]) => void
  return {
    default: function counted(this: { parser: (doc: string) => unknown }, ...args: unknown[]) {
      real.apply(this, args)
      const parser = this.parser
      this.parser = (doc: string) => ((read.chars += doc.length), parser(doc))
    },
  }
})

// Off, a streaming list is parsed whole, as it was before markdown-list.ts: what every frame is compared with.
const byItem = vi.hoisted(() => ({ on: true }))
vi.mock('./markdown-list.ts', async (original) => {
  const real = await original<typeof import('./markdown-list.ts')>()
  return { ...real, drawnList: (...args: Parameters<typeof real.drawnList>) => (byItem.on ? real.drawnList(...args) : undefined) }
})

const { loadListStream, loadMath, Markdown } = await import('./markdown.tsx')
const { itemsParsed, streamingList } = await import('./markdown-list.ts')
await loadListStream()
await loadMath()

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// The HTML with each element's attributes in one order: the order depends on which was set first, and says nothing. Nor
// does an empty style, left on an element drawn again without the style it had.
const markup = (host: HTMLElement) => {
  const copy = host.cloneNode(true) as HTMLElement
  for (const el of copy.querySelectorAll('*')) {
    const attributes = [...el.attributes].map(({ name, value }) => [name, value] as const).sort(([a], [b]) => (a < b ? -1 : 1))
    for (const [name] of attributes) el.removeAttribute(name)
    for (const [name, value] of attributes) if (name !== 'style' || value) el.setAttribute(name, value)
  }
  return copy.innerHTML
}

function drawer() {
  const host = document.createElement('div')
  const root = createRoot(host)
  return {
    host,
    html(text: string, draft?: boolean) {
      act(() =>
        root.render(
          <LazyMotion features={domAnimation} strict>
            <Tooltip.Provider delayDuration={0}>
              <Markdown className="assistant" text={text} draft={draft} />
            </Tooltip.Provider>
          </LazyMotion>,
        ),
      )
      return markup(host)
    },
    done: () => act(() => root.unmount()),
  }
}
const old = drawer()
const parsedWhole = (text: string, draft?: boolean) => {
  byItem.on = false
  try {
    return old.html(text, draft)
  } finally {
    byItem.on = true
  }
}

// Items enough that the list is long (LONG_LIST), before the part each case is about.
const filler = (mark: (i: number) => string, gap = '') =>
  Array.from({ length: 3 }, (_, i) => `${mark(i)}item ${i} with **bold**, \`code\` and words${' that make this list long'.repeat(14)}\n${gap}`).join('')
const dash = () => '- '
const one = (i: number) => `${i + 1}. `

// `fast`: drawn item by item, at least at some point; the others must still draw right, parsed whole.
const LISTS: Record<string, { text: string; fast: boolean }> = {
  'a tight list': { fast: true, text: `${filler(dash)}- next\n- **last** one` },
  'a loose list': { fast: true, text: `${filler(dash, '\n')}- next\n\n- last` },
  'tight, then loose late: every item changes': { fast: true, text: `${filler(dash)}- next\n\n- last\n- end` },
  'loose from two paragraphs in one item': { fast: true, text: `${filler(dash)}- first\n\n  second\n- end` },
  'numbered, on from 4': { fast: true, text: `${filler((i) => `${i + 4}. `)}7. next\n8. last` },
  'numbered with )': { fast: true, text: `${filler((i) => `${i + 1}) `)}4) next\n5) last` },
  'numbers all 1': { fast: true, text: `${filler(() => '1. ')}1. next\n1. last` },
  'nested lists, tight and loose': { fast: true, text: `${filler(dash)}- a\n  - b\n  - c\n    1. d\n    2. e\n- f\n  - g\n\n  - h\n- i` },
  'under a numbered item': { fast: true, text: `${filler(one)}4. a\n   - b\n   - c\n5. d\n\n   e` },
  'words before it': { fast: true, text: `Here:\n\nSteps:\n${filler(dash)}- a\n- b` },
  'words after it': { fast: true, text: `${filler(dash)}- a\n- b\n\nDone.` },
  'code in items': { fast: true, text: `${filler(dash)}- a\n  \`\`\`ts\n  const x = 1\n\n  - not an item\n  \`\`\`\n- b\n\n      indented\n- c` },
  'a fence an item leaves open': { fast: true, text: `${filler(dash)}- a\n  \`\`\`\n  code\n\n- b\n- c` },
  tasks: { fast: true, text: `${filler(dash)}- [ ] open\n- [x] done\n- plain` },
  'loose tasks': { fast: true, text: `${filler(() => '- [ ] ')}- [x] done\n\n- [ ] open` },
  'quotes, headings and HTML in items': { fast: true, text: `${filler(dash)}- > quoted\n  > more\n- # Heading\n- <b>raw</b><br>\n- <div>\n  x\n- end` },
  'links, paths and math': { fast: true, text: `${filler(dash)}- [docs](https://example.com) and packages/ui/src/a.ts:3\n- $x^2$ and $5\n- https://example.com/a_b_c` },
  'a table in an item': { fast: true, text: `${filler(dash)}- a\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n- b` },
  'an unindented line that carries an item on': { fast: true, text: `${filler(dash)}- a\ncarried on\n- b` },
  'another mark starts another list': { fast: true, text: `${filler(dash)}* a\n* b` },
  'a rule between items': { fast: true, text: `${filler(dash)}- a\n- - -\n- b` },
  'one space before the marks': { fast: true, text: `${filler(dash)} - a\n - b` },
  'an empty item': { fast: true, text: `${filler(dash)}-\n- b` },
  'wide marks and tabs': { fast: true, text: `${filler(dash)}-   a\n\n    b\n-      code\n-\tc` },
  'a definition in it': { fast: true, text: `${filler(dash)}- see [x]\n- [x]: https://example.com\n- end` },
  'a list in a fence': { fast: false, text: `\`\`\`\n${filler(dash)}- a\n\`\`\`` },
  'two lists': { fast: false, text: `${filler(dash)}\n${filler(one)}4. a` },
}

describe('a streaming list draws exactly as the whole text parsed at once, at every character', () => {
  for (const [name, { text, fast }] of Object.entries(LISTS)) {
    test(name, () => {
      const before = itemsParsed()
      const streaming = drawer()
      // The filler is the same in every case: only the end of it, then the case's own.
      for (let at = Math.max(1, text.length - 90); at <= text.length; at++) {
        const shown = text.slice(0, at)
        expect(streaming.html(shown, true), JSON.stringify(shown.slice(-80))).toBe(parsedWhole(shown, true))
      }
      expect(streaming.html(text)).toBe(parsedWhole(text))
      streaming.done()
      if (fast) expect(itemsParsed()).toBeGreaterThan(before)
      else expect(itemsParsed()).toBe(before)
    })
  }

  test('lists put together at random', () => {
    // A fixed sequence, so a failure replays.
    let seed = 7
    const pick = <T,>(from: T[]) => from[(seed = (seed * 48271) % 2147483647) % from.length]!
    const lines = ['words', '**bold** words', '`code`', '[ ] task', '> quote', '# head', '```\n  x\n  ```', '```\n  x', '- inner', '1. inner', '$$\n  x\n  $$', '<div>', '    deep', '***', 'a\n  ---']
    const under = ['', '\n', '\n  more', '\n\n  apart', '\n  - in\n  - in', '\n  - in\n\n  - in', '\n\n\n', '\n\n      code', '\n  ```\n  c\n\n  ```', '\n  ***', '\n  - in\n\n    deep', '\nlazy', '\n\n  1. a\n\n  2. b']
    const before = itemsParsed()
    for (let n = 0; n < 250; n++) {
      const text = `${pick(['', '', 'Intro:\n', 'Intro\n\n'])}${filler(dash)}${Array.from({ length: 4 }, () => `- ${pick(lines)}${pick(under)}`).join('\n')}`
      const streaming = drawer()
      expect(streaming.html(text, true), JSON.stringify(text.slice(-160))).toBe(parsedWhole(text, true))
      streaming.done()
    }
    expect(itemsParsed()).toBeGreaterThan(before)
  })
})

test('the parts of a streaming list', () => {
  expect(streamingList('Steps:\n- a\n  b\n\n- c')).toEqual({ head: 'Steps:\n', items: ['- a\n  b\n\n', '- c'], mark: '- ' })
  expect(streamingList('3) a\n4) b')).toEqual({ head: '', items: ['3) a\n', '4) b'], mark: '1) ' })
  for (const text of ['words', '- a\nlazy\n- b', '- a\n* b', '- a\n- [x]: y', '- a\n\tb', '-     code\n- b']) expect(streamingList(text), text).toBeUndefined()
})

test('a finished item is parsed once, however many come after it, and keeps its element', () => {
  const item = (i: number) => `- item ${i} has some **words** and \`code\` in it\n`
  const text = Array.from({ length: 120 }, (_, i) => item(i)).join('')
  const streaming = drawer()
  streaming.html(text.slice(0, 1500), true)
  const first = streaming.host.querySelector('li')
  read.chars = 0
  let frames = 0
  for (let at = 1500; at <= text.length; at += 11, frames++) streaming.html(text.slice(0, at), true)
  // Each frame reads the item being typed, and a finished one once more. Parsed whole, a frame read ~3,400 on average.
  expect(read.chars / frames).toBeLessThan(item(100).length * 2)
  expect(streaming.host.querySelector('li')).toBe(first)
  streaming.done()
})
