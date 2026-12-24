// @vitest-environment jsdom
// The one bar (Meter): fills to its value with barFill's rules, takes the level's colour, says what it measures to
// screen readers only when given a label, and slides a band when there's no value.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ReactNode } from 'react'
import { Meter } from './controls.tsx'
import { MIN_BAR_FILL } from './usage-limits.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const draw = async (node: ReactNode) => {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig reducedMotion="always">{node}</MotionConfig>
      </LazyMotion>,
    ),
  )
  await act(() => new Promise((done) => setTimeout(done, 50)))
}
const bar = () => container.querySelector('[data-meter]') as HTMLElement
const fill = () => (bar().firstElementChild as HTMLElement).style.transform

test('0% is an empty track, a little shows a sliver, a lot fills to it', async () => {
  await draw(<Meter value={0} />)
  expect(fill()).toMatch(/scaleX\(0\)/)
  await draw(<Meter value={0.006} />)
  expect(fill()).toContain(`scaleX(${MIN_BAR_FILL})`)
  await draw(<Meter value={0.42} />)
  expect(fill()).toMatch(/scaleX\(0\.42\)/)
  await draw(<Meter value={1.5} />)
  expect(fill()).toMatch(/scaleX\(1\)|none/)
})

test('one height per size and one track everywhere', async () => {
  await draw(<Meter value={0.5} />)
  expect(bar().className).toContain('h-6')
  // The track is the wash tint, not bg-raised: in dark, bg-raised is the very tone of the lifted card a
  // Meter sits on (Settings → Usage), so the track vanished there.
  expect(bar().className).toContain('bg-wash')
  expect(bar().className).not.toContain('bg-raised')
  await draw(<Meter value={0.5} size="small" className="w-120" />)
  expect(bar().className).toContain('h-4')
  expect(bar().className).toContain('w-120')
})

test('the fill takes the tone', async () => {
  await draw(<Meter value={0.9} tone="red" />)
  expect(bar().firstElementChild!.className).toContain('bg-red')
  await draw(<Meter value={0.85} tone="amber" />)
  expect(bar().firstElementChild!.className).toContain('bg-amber')
})

test('with a label it is a meter or progress bar screen readers read; without one it is hidden', async () => {
  await draw(<Meter value={0.3} label="Weekly" valueText="30% used" />)
  expect(bar().getAttribute('role')).toBe('meter')
  expect(bar().getAttribute('aria-label')).toBe('Weekly')
  expect(bar().getAttribute('aria-valuenow')).toBe('30')
  expect(bar().getAttribute('aria-valuetext')).toBe('30% used')
  await draw(<Meter value={0.4} role="progressbar" label="Installing" />)
  expect(bar().getAttribute('role')).toBe('progressbar')
  await draw(<Meter value={0.4} />)
  expect(bar().getAttribute('role')).toBeNull()
  expect(bar().getAttribute('aria-hidden')).toBe('true')
})

test('without a value it slides a band and claims no value', async () => {
  await draw(<Meter role="progressbar" label="Installing Nord" />)
  expect(bar().dataset.meter).toBe('indeterminate')
  expect(bar().getAttribute('aria-valuenow')).toBeNull()
  expect(bar().querySelector('.indeterminate')).not.toBeNull()
})
