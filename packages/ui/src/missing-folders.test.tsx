// @vitest-environment jsdom
// A space's folder moved, renamed or on a drive that isn't connected: one calm line above the message box says so
// before the user sends, with the way to the panel where it can be fixed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ContextItem } from '@kothar/core/shared'
import { MissingFolders } from './chat/missing-folders.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[] = []
const send = (m: ClientMessage) => void sent.push(m)
beforeEach(() => {
  sent = []
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const folder = (path: string, missing = true): ContextItem => ({
  section: 'folders',
  path: `/Users/me/${path}`,
  from: 'c1',
  text: '',
  ...(missing && { missing: true as const, was: `~/${path}` }),
})
function render(items: ContextItem[] | undefined, connected = true) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <MissingFolders chatId="c1" items={items} connected={connected} send={send} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const line = () => container.querySelector('[role="status"]')?.textContent

test('says which folder is gone and where it was, and goes once it is back', async () => {
  render([folder('code/invoices', false)])
  expect(container.textContent).toBe('')
  render([folder('code/invoices')])
  expect(line()).toBe('invoices isn’t at ~/code/invoices any more')
  expect(container.querySelector('button')?.textContent).toBe('Folders and files')
  render([folder('code/invoices', false)])
  await vi.waitFor(() => expect(container.textContent).toBe(''))
})

test('several share one line', () => {
  render([folder('code/invoices'), folder('code/site'), folder('code/here', false)])
  expect(line()).toBe('invoices and site aren’t where they were')
  render([folder('code/invoices'), folder('code/site'), folder('code/api')])
  expect(line()).toBe('invoices and 2 more folders aren’t where they were')
  render([folder('a/app'), folder('b/app')])
  expect(line()).toBe('2 folders aren’t where they were')
})

test('a missing file, or items that have not arrived, show nothing', () => {
  render(undefined)
  render([{ ...folder('notes.md'), section: 'files' }])
  expect(container.textContent).toBe('')
})

test('looks for the folders again when the user comes back to the window, once, and only then', () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  render([folder('code/invoices', false)])
  const blur = () => (focus.mockReturnValue(false), act(() => void window.dispatchEvent(new Event('blur'))))
  const back = () => (focus.mockReturnValue(true), act(() => void window.dispatchEvent(new Event('focus'))))
  expect(sent).toEqual([])
  blur()
  back()
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
  expect(sent).toEqual([{ type: 'context.get', chatId: 'c1' }])
  // No folder to look for, or no Kothar to ask: nothing is sent.
  render([])
  blur()
  back()
  render([folder('code/invoices', false)], false)
  blur()
  back()
  expect(sent).toHaveLength(1)
})
