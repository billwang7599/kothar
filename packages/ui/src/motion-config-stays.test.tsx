// @vitest-environment jsdom
// The app's MotionConfig sits inside App, which renders on every streamed chunk. With reduced motion on it's given a
// `{ duration: 0 }` transition; whether that's a new object each render or one shared one, an App render must not reach
// a motion element whose own parent didn't render.
import { act, memo, Profiler, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, m, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { motionTransition, TRANSITION } from './controls.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let drawn = 0

// A part of the app that doesn't change: memoized, with motion elements inside, so it draws only if motion's context does.
const Still = memo(function Still() {
  return (
    <Profiler id="still" onRender={() => drawn++}>
      <m.div animate={{ opacity: 1 }} />
      <m.span animate={{ x: 0 }} />
    </Profiler>
  )
})

// App's part: it renders on each chunk, below LazyMotion, which main.tsx renders once outside it.
const listeners = new Set<() => void>()
let chunk = 0
let transitionOf: () => object = () => ({})
function Shell() {
  useSyncExternalStore(
    (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    () => chunk,
  )
  const transition = transitionOf()
  return (
    <MotionConfig reducedMotion="user" transition={transition}>
      <p>{chunk}</p>
      <Still />
    </MotionConfig>
  )
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  drawn = 0
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const stream = (of: () => object) => {
  transitionOf = of
  chunk = 0
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Shell />
      </LazyMotion>,
    ),
  )
  for (let i = 0; i < 50; i++) {
    chunk++
    act(() => {
      for (const listener of listeners) listener()
    })
  }
}

test('with reduced motion on, streamed chunks redraw no unrelated motion element', () => {
  stream(() => motionTransition(true))
  expect(drawn).toBe(1)
})

test('even a fresh { duration: 0 } each render redraws nothing: MotionConfig compares the transition by value', () => {
  stream(() => ({ duration: 0 }))
  expect(drawn).toBe(1)
})

test('with motion on, chunks redraw nothing either', () => {
  stream(() => motionTransition(false))
  expect(drawn).toBe(1)
})

test('the transition is one shared object per mode', () => {
  expect(motionTransition(true)).toBe(motionTransition(true))
  expect(motionTransition(true)).toEqual({ duration: 0 })
  expect(motionTransition(false)).toBe(TRANSITION)
})
