// @vitest-environment jsdom
// MOTION.collapse clips only while it grows: once open it shows what reaches past its box, like a toast's shadow or a
// focus ring. Motion paints a transitionEnd value only if that value already exists, so the open state names overflow
// too; without it the box stayed clipped until something else redrew it, and every toast had a grey band under it
// where its shadow was cut off (styles.css has no say over an inline overflow).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AnimatePresence, domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { MOTION, SidePanel, Toast, TRANSITION } from './controls.tsx'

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

function show(children: React.ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig reducedMotion="never" transition={TRANSITION}>
          <AnimatePresence>{children}</AnimatePresence>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

test('a toast stops clipping its shadow once it has grown in', async () => {
  show(null)
  show(<Toast key={1} toast={{ id: 1, message: 'Kothar can’t sandbox engines here yet.', kind: 'error' }} dismiss={() => {}} />)
  const slot = container.querySelector('[data-kind]')!.parentElement!
  expect(slot.style.overflow).toBe('hidden')
  await vi.waitFor(() => expect(slot.style.overflow).toBe('visible'), { timeout: 3000 })
})

test('the open state names overflow, so motion paints its end value', () => {
  expect(MOTION.collapse.animate).toMatchObject({ overflow: 'hidden', transitionEnd: { overflow: 'visible' } })
})

test('a side panel stops clipping once it has slid open, so its resize handle reaches past the edge', async () => {
  show(null)
  show(
    <SidePanel key="p" side="right" overlay={false}>
      <p data-panel-body>panel</p>
    </SidePanel>,
  )
  const panel = container.querySelector('[data-panel-body]')!.parentElement!
  expect(panel.style.overflow).toBe('hidden')
  await vi.waitFor(() => expect(panel.style.overflow).toBe('visible'), { timeout: 3000 })
})
