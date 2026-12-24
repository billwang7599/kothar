// @vitest-environment jsdom
// The right sidebar opened by its key at 700 px (over the chat, as a sheet) puts focus on its first tab; that tab's
// tooltip showed at once. A tooltip opens on focus only when the user moved focus there (Tab, the arrows); focus a view
// moves by itself waits for the pointer, after the usual 600 ms.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Hint, SidePanel } from './controls.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const shown = () => document.querySelector('[data-radix-popper-content-wrapper]')?.textContent ?? ''
const key = (init: KeyboardEventInit) => document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))

function draw(open: boolean) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider delayDuration={600}>
            <button type="button">Message box</button>
            {open && (
              <SidePanel side="right" overlay>
                <div role="tablist">
                  <Hint text="Files">
                    <button type="button" role="tab" aria-selected="true">
                      F
                    </button>
                  </Hint>
                  <Hint text="Plan">
                    <button type="button" role="tab" aria-selected="false">
                      P
                    </button>
                  </Hint>
                </div>
              </SidePanel>
            )}
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

test('a sidebar opened by its key takes focus on its first tab without showing that tab’s tooltip', () => {
  draw(false)
  // ⌘] opens the right sidebar; at 700 px it slides over the chat and focus moves to its open tab.
  act(() => key({ key: ']', metaKey: true }))
  draw(true)
  const [files, plan] = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
  expect(document.activeElement).toBe(files)
  expect(shown()).toBe('')
  // Moving on by key is the user's own move: the next tab says what it is at once.
  act(() => key({ key: 'ArrowRight' }))
  act(() => plan!.focus())
  expect(shown()).toContain('Plan')
})
