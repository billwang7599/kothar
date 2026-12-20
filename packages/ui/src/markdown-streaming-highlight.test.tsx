// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { loadColours } from './code-colours.ts'
import { Markdown } from './markdown.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Syntax highlighting is in before any test draws, so no test depends on when the late parsers arrive
// (markdown-syntax-highlighting.test.tsx covers drawing before they do).
beforeAll(async () => void (await loadColours()))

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

test('a streaming reply leaves the block still being typed plain, and highlights it once the reply moves past it', async () => {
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
