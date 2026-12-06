// @vitest-environment jsdom
// Why main.tsx renders LazyMotion at the root, outside App: LazyMotion hands its context a new object each time it
// renders, so a re-render of whatever renders it redraws every motion element below, even inside a memoized component.
// If this first test ever fails, motion fixed that, and LazyMotion could go back inside App.
import { act, memo, Profiler, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, m } from 'motion/react'
import { afterEach, beforeEach, expect, test } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
const shell = { bump: () => {} }
const expose = (bump: () => void) => {
  shell.bump = bump
}
let rowRenders = 0

beforeEach(() => {
  rowRenders = 0
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

// A memoized row with a motion element in it, as the transcript's are.
const Row = memo(function Row() {
  return (
    <Profiler id="row" onRender={() => rowRenders++}>
      <m.div animate={{ opacity: 1 }}>row</m.div>
    </Profiler>
  )
})

/** Re-renders on bump(), as App does on every streamed chunk; wraps its children in LazyMotion when told to. */
function Shell({ lazy }: { lazy: boolean }) {
  const [, setN] = useState(0)
  expose(() => setN((n) => n + 1))
  const rows = <Row />
  return lazy ? (
    <LazyMotion features={domAnimation} strict>
      {rows}
    </LazyMotion>
  ) : (
    rows
  )
}

test('a LazyMotion that re-renders redraws the memoized rows under it', () => {
  act(() => root.render(<Shell lazy />))
  rowRenders = 0
  act(() => shell.bump())
  expect(rowRenders).toBe(1)
})

test('with LazyMotion above the component that re-renders, the memoized rows stay as they are', () => {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Shell lazy={false} />
      </LazyMotion>,
    ),
  )
  rowRenders = 0
  act(() => shell.bump())
  expect(rowRenders).toBe(0)
})
