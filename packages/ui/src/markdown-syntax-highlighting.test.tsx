// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, expect, test, vi } from 'vitest'
import { coloursIn, loadColours } from './code-colours.ts'
import { CHAT_HIGHLIGHT_MAX_CHARS, Markdown } from './markdown.tsx'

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
const HUGE = '```ts\n' + 'const x = 1\n'.repeat(Math.ceil(CHAT_HIGHLIGHT_MAX_CHARS / 12) + 1) + '```'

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

test('a code block in a reply draws plain, then gets syntax highlighting once the parsers are in', async () => {
  const { host } = draw(REPLY)
  const streaming = draw(`${REPLY}\n\nmore to come`, true).host
  const huge = draw(HUGE).host
  expect(coloursIn()).toBeUndefined()
  expect(host.querySelector('[class*="tok-"]')).toBeNull()
  expect(blocks(host)).toHaveLength(3)

  gate.open()
  await act(() => loadColours())
  const [ts, unknown, none] = blocks(host)
  expect(ts!.querySelector('.tok-keyword')?.textContent).toBe('const')
  expect(ts!.querySelector('.tok-comment')?.textContent).toBe('// one')
  expect(ts!.querySelector('.tok-string')?.textContent).toBe('"x"')
  // An unknown or missing language stays plain, and so does a block too long to parse quickly.
  expect(unknown!.querySelector('[class*="tok-"]')).toBeNull()
  expect(none!.querySelector('[class*="tok-"]')).toBeNull()
  expect(huge.querySelector('[class*="tok-"]')).toBeNull()
  expect(huge.querySelector('pre')!.textContent!.length).toBeGreaterThan(CHAT_HIGHLIGHT_MAX_CHARS)
  // A streaming reply highlights blocks it has moved past.
  expect(blocks(streaming)[0]!.querySelector('.tok-keyword')?.textContent).toBe('const')
})

test('a streaming reply leaves the block still being typed plain, and highlights it once the reply moves past it', async () => {
  gate.open()
  await act(() => loadColours())
  // Two lines in, so the block shows while still open (a fence waits until it's known to hold more than one).
  const open = 'Here:\n\n```ts\nconst a = 1\nconst b = 2\n'
  const { host, render } = draw(open, true)
  expect(host.querySelector('pre')!.textContent).toBe('const a = 1\nconst b = 2\n')
  expect(host.querySelector('[class*="tok-"]')).toBeNull()
  render(`${open}\`\`\``)
  expect(host.querySelector('[class*="tok-"]')).toBeNull()
  render(`${open}\`\`\`\n\nDone.`)
  expect(host.querySelector('.tok-keyword')?.textContent).toBe('const')
})
