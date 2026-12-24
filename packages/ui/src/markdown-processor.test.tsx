// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { coloursIn, loadColours } from './code-colours.ts'
import { loadMath, Markdown, markdownProcessorsMade, parseViaReactMarkdown } from './markdown.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// The syntax highlighting parsers arrive only when the test lets them, however fast or slow the machine is.
const gate = vi.hoisted(() => {
  let open = () => {}
  const opened = new Promise<void>((done) => (open = done))
  return { open: () => open(), opened }
})
vi.mock('./highlight.ts', async (original) => {
  await gate.opened
  return original()
})

// Markdown builds its parser and plugins once per plugin set (with or without KaTeX) and reuses them for every parse,
// rather than building them again per text, as react-markdown's <Markdown> does. What it draws must not change.

const wrap = (node: ReactNode) => (
  <LazyMotion features={domAnimation} strict>
    <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
  </LazyMotion>
)
// Drawn into the page as the app draws it (code blocks read stores that a server render can't).
function drawn(node: ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(wrap(node)))
  const out = host.innerHTML
  act(() => root.unmount())
  host.remove()
  return out
}
const html = (text: string, draft?: boolean) => drawn(<Markdown className="assistant" text={text} draft={draft} />)
const reference = (text: string) => drawn(<div className="markdown assistant">{parseViaReactMarkdown(text)}</div>)

const TEXTS = [
  '# Title\n\nSome *em*, **strong**, ~~gone~~ and `code`.',
  '| a | b |\n|---|:-:|\n| 1<br>2 | x |',
  '- [ ] open task\n- [x] done task\n  - nested',
  '1. one\n2. two\n\n> quoted\n> text',
  '```ts\nconst a = 1 // one\n```\n\n```\nplain\n```\n\n```sh\nnpm test\n```',
  'A footnote[^1] and https://example.com autolink.\n\n[^1]: The note.',
  '[link](https://kothar.sh "Title") and ![pic](/tmp/a.png) and [bad](javascript:alert(1))',
  'Edit `packages/ui/src/markdown.tsx:12` and src/app.ts too.',
  'Raw <b>html</b> stays text, <br> breaks.',
  'so $x^2$ grows\n\n$$\ny_1 + y_2\n$$\n\nplain $5 and $10',
]

test('Markdown draws exactly what react-markdown draws with the same plugins, before and after KaTeX is in', async () => {
  for (const text of TEXTS) expect(html(`${text}\n\n<!-- before -->`)).toBe(reference(`${text}\n\n<!-- before -->`))
  await loadMath()
  for (const text of TEXTS) expect(html(`${text}\n\n<!-- after -->`)).toBe(reference(`${text}\n\n<!-- after -->`))
})

test('the processor is built once per plugin set, however many texts and streamed blocks are parsed', async () => {
  await loadMath()
  html('warm up')
  const made = markdownProcessorsMade()
  for (let i = 0; i < 20; i++) html(`text ${i} with **bold** and a table\n\n| a |\n|---|\n| ${i} |`)
  for (let i = 0; i < 20; i++) html(`streaming ${i}\n\nnext block ${i}\n\n\`\`\`ts\nconst x = ${i}\n`, true)
  expect(markdownProcessorsMade()).toBe(made)
})

test('syntax highlighting arriving late still colours a block whose text was parsed before it came', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(wrap(<Markdown className="assistant" text={'Here:\n\n```ts\nconst a = 1 // one\n```'} />)))
  expect(coloursIn()).toBeUndefined()
  expect(host.querySelector('[class*="tok-"]')).toBeNull()
  const plain = host.querySelector('pre')!.textContent
  const made = markdownProcessorsMade()

  gate.open()
  await act(() => loadColours())
  expect(host.querySelector('.tok-keyword')?.textContent).toBe('const')
  expect(host.querySelector('.tok-comment')?.textContent).toBe('// one')
  expect(host.querySelector('pre')!.textContent).toBe(plain)
  expect(markdownProcessorsMade()).toBe(made)
  act(() => root.unmount())
  host.remove()
})
