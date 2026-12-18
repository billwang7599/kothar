// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, expect, test, vi } from 'vitest'
import { coloursIn, loadColours } from './code-colours.ts'
import { Markdown } from './markdown.tsx'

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

// Code blocks in chat replies get syntax highlighting from the same late-loaded parsers as code views
// (code-colours.ts): plain until they're in, then only their colours change.
const REPLY = [
  'Here it is:',
  '',
  '```ts',
  'const a = 1 // one',
  'export function f() {',
  '  return "x"',
  '}',
  '```',
  '',
  '```brainfuck',
  '++[>+<-]',
  '```',
  '',
  '```',
  'no language',
  '```',
].join('\n')
const roots: (() => void)[] = []
afterEach(() => roots.splice(0).forEach((done) => done()))
function draw(text: string, draft = false) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (next: string) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation} strict>
          <Tooltip.Provider delayDuration={0}>
            <Markdown className="assistant" text={next} draft={draft} />
          </Tooltip.Provider>
        </LazyMotion>,
      ),
    )
  render(text)
  roots.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  return { host, render }
}
const blocks = (host: Element) => [...host.querySelectorAll('.code-block')]
// The block's markup without its highlighted spans: what it would be with no syntax highlighting at all.
const unhighlighted = (el: Element) => el.outerHTML.replace(/<span class="tok-[^"]*">|<\/span>/g, '')

test('syntax highlighting changes only the colours: the same text, boxes, classes and Copy code', async () => {
  expect(coloursIn()).toBeUndefined()
  const { host } = draw(REPLY)
  expect(host.querySelector('[class*="tok-"]')).toBeNull()
  const before = { blocks: blocks(host).map((block) => block.outerHTML), text: host.textContent, html: host.innerHTML }
  const pre = host.querySelector('pre')!
  const copy = host.querySelector('[aria-label="Copy code"]')!

  gate.open()
  await act(() => loadColours())
  expect(host.querySelector('.tok-keyword')).not.toBeNull()
  // The same elements, kept rather than drawn again, with the same text.
  expect(host.querySelector('pre')).toBe(pre)
  expect(host.querySelector('[aria-label="Copy code"]')).toBe(copy)
  expect(host.textContent).toBe(before.text)
  expect(pre.textContent).toBe('const a = 1 // one\nexport function f() {\n  return "x"\n}\n')
  // Take away the highlighted spans and every block is exactly as it was.
  expect(blocks(host).map(unhighlighted)).toEqual(before.blocks)
  expect(host.innerHTML).not.toBe(before.html)
})
