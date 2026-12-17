// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { expect, test } from 'vitest'
import { loadMath, Markdown } from './markdown.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// KaTeX stays out of the window's main code: it loads when a text first has math, and the text draws again with it.
test('a formula holds its place until KaTeX is in, then draws as math, its TeX never shown as code', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const draw = (text: string, draft = false) => (
    <LazyMotion features={domAnimation} strict>
      <Tooltip.Provider delayDuration={0}>
        <Markdown className="assistant" text={text} draft={draft} />
        <Markdown className="assistant" text={`streaming ${text}`} draft />
      </Tooltip.Provider>
    </LazyMotion>
  )
  act(() => root.render(draw('so $x^2$ grows\n\n$$\ny_1 + y_2\n$$\n\nplain $5 and $10')))
  expect(host.innerHTML).not.toContain('katex')
  expect(host.innerHTML).not.toContain('x^2')
  expect(host.innerHTML).not.toContain('y_1')
  expect(host.querySelectorAll('.math-held')).toHaveLength(4)
  expect(host.textContent).toContain('plain $5 and $10')
  await act(() => loadMath())
  expect(host.querySelectorAll('.math-held')).toHaveLength(0)
  expect(host.querySelectorAll('.katex-display')).toHaveLength(2)
  expect(host.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(4)
  act(() => root.unmount())
  host.remove()
})

test('a late module loads once, however often it is started', async () => {
  const { late } = await import('./late.ts')
  let loads = 0
  const code = late(async () => ++loads)
  expect(code.get()).toBeUndefined()
  expect(loads).toBe(0)
  await code.start()
  await code.start()
  expect(loads).toBe(1)
  expect(code.get()).toBe(1)
})
