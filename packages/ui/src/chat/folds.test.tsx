// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { foldKey, forgetFolds, KEPT_FOLDS, setFold } from './folds.ts'
import { Row } from './parts.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  forgetFolds()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

// Motion finishes even a 0-length animation (the body's exit) on its next frame, so each step waits for that frame
// inside act: the update lands where the test can see it, not as a stray act warning after the step.
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
const settled = (step: () => void) =>
  act(async () => {
    step()
    await frame()
  })

const show = (fold?: string) =>
  settled(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>{fold === 'none' ? null : <Row summary="3 steps" fold={fold}>the steps</Row>}</MotionConfig>
      </LazyMotion>,
    ),
  )
const button = () => container.querySelector('button')!

describe('a folded row the user opened', () => {
  test('is still open after leaving the page and coming back', async () => {
    const key = foldKey('c1', 'steps', 12)
    await show(key)
    expect(button().getAttribute('aria-expanded')).toBe('false')
    await settled(() => button().click())
    expect(button().getAttribute('aria-expanded')).toBe('true')
    await show('none')
    expect(container.querySelector('button')).toBeNull()
    await show(key)
    expect(button().getAttribute('aria-expanded')).toBe('true')
    // Another row's choice is its own.
    await show(foldKey('c1', 'steps', 40))
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })

  test('without a key, is open only while it stays in the page', async () => {
    await show(undefined)
    await settled(() => button().click())
    expect(button().getAttribute('aria-expanded')).toBe('true')
    await show('none')
    await show(undefined)
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })

  test('choices kept are bounded', async () => {
    for (let i = 0; i < KEPT_FOLDS + 5; i++) setFold(`c/steps/${i}`, true)
    await show('c/steps/0')
    expect(button().getAttribute('aria-expanded')).toBe('false')
    await show(`c/steps/${KEPT_FOLDS + 4}`)
    expect(button().getAttribute('aria-expanded')).toBe('true')
  })
})
