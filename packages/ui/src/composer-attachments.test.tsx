// @vitest-environment jsdom
// The message box's files: a failed upload keeps its chip with Try again, and what Send says while one holds it back.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Composer, notReadyText } from './chat/composer.tsx'
import type { ChatView, modelMenu } from './state.ts'
import type { Pending } from './chat/attachments.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const CHAT = { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView

function renderBox(pending: Pending[], { connected = true } = {}) {
  const retry = vi.fn()
  const unattach = vi.fn()
  const submit = vi.fn(() => false)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer
              chat={CHAT}
              connected={connected}
              pending={pending}
              unattach={unattach}
              attach={async () => {}}
              retry={retry}
              canSend={connected}
              canQueue={false}
              canChange={connected}
              steers={false}
              questionWaits={false}
              menu={MENU}
              setModel={() => {}}
              stop={() => {}}
              submit={submit}
              interrupt={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { retry, unattach, submit }
}

const failed: Pending = { id: 'f', name: 'big-recording.mov', mimeType: 'video/quicktime', size: 11_000_000, failed: { retry: true } }
const refused: Pending = { ...failed, id: 'r', name: 'huge.bin', failed: { reason: 'This file is 300 MB. The most you can attach is 200 MB: change it in Settings → General.', retry: false } }
const picture: Pending = { id: 'p', name: 'shot.png', mimeType: 'image/png', size: 12_000_000, preview: 'blob:x', failed: { retry: true } }

test('a failed upload keeps its chip, marked, with a line under the files that offers Try again', () => {
  const { retry, unattach } = renderBox([failed])
  const chip = container.querySelector('ul[aria-label="Attachments"] li')!
  expect(chip.textContent).toContain('Couldn’t upload')
  const line = container.querySelector('[data-unsent]')!
  expect(line.textContent).toContain('Couldn’t upload big-recording.mov.')
  // The line sits outside the files' list, so a scrolled list never hides it.
  expect(line.closest('ul')).toBeNull()
  act(() => line.querySelector<HTMLButtonElement>('button[aria-label="Try uploading big-recording.mov again"]')!.click())
  expect(retry).toHaveBeenCalledWith(failed)
  // The button goes as the upload starts, so focus goes to the box, not the page.
  expect(document.activeElement).toBe(container.querySelector('textarea'))
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Remove big-recording.mov"]')!.click())
  expect(unattach).toHaveBeenCalledWith([failed])
})

test("a file the core refused shows the core's reason and Remove, not Try again", () => {
  renderBox([refused])
  const line = container.querySelector('[data-unsent]')!
  expect(line.textContent).toContain('Couldn’t upload huge.bin. This file is 300 MB. The most you can attach is 200 MB')
  expect(line.querySelector('button')!.textContent).toBe('Remove')
})

test('a failed picture, whose chip is too small for a button, gets Try again on the line under the files', () => {
  renderBox([picture])
  expect(container.querySelector('[data-size]')!.textContent).toBe('Failed')
  expect(container.querySelector('button[aria-label="Try uploading shot.png again"]')).not.toBeNull()
})

test('Send held back by a failed file says it failed, never that it is still uploading', () => {
  expect(notReadyText(failed)).toBe('big-recording.mov didn’t upload. Try again or remove it to send; your message stays in the box.')
  expect(notReadyText(refused)).toBe('huge.bin didn’t upload. Remove it to send; your message stays in the box.')
  expect(notReadyText({ ...failed, failed: undefined, progress: 0.4 })).toBe("big-recording.mov is still uploading. Send once it's done.")
})

test('many files scroll in a list held to about two rows, padded for the × buttons, fading where there is more', () => {
  const many = Array.from({ length: 9 }, (_, i): Pending => ({ id: `${i}`, name: `notes-${i}.txt`, mimeType: 'text/plain', size: 10, base64: '' }))
  renderBox(many)
  const list = container.querySelector<HTMLElement>('ul[data-attachments]')!
  const classes = list.className.split(' ')
  expect(classes).toEqual(expect.arrayContaining(['max-h-[calc(2*48px+6px+4px)]', 'overflow-y-auto', 'edge-fade-y', 'pt-4', 'px-4', 'focus-visible:outline-2']))
  // jsdom lays nothing out, so the list never overflows here: no Tab stop of its own until it does (useEdgeFade).
  expect(list.getAttribute('tabindex')).toBeNull()
})

test('a long file name cut in the middle is read whole, as one piece, by a screen reader', () => {
  const name = 'notes-3-long-long-long-file.txt'
  renderBox([{ id: 'n', name, mimeType: 'text/plain', size: 10, base64: '' }])
  const shown = container.querySelector('ul[data-attachments] li')!
  const read = [...shown.querySelectorAll('span')].filter((s) => !s.closest('[aria-hidden="true"]') && s.children.length === 0).map((s) => s.textContent)
  // Only the whole name: never the two halves the eye sees.
  expect(read.filter((text) => !!text && name.includes(text))).toEqual([name])
  expect(shown.querySelector('.sr-only')!.textContent).toBe(name)
})

test('the box lays out Arabic or Hebrew right to left, from what is typed (dir="auto")', () => {
  renderBox([])
  expect(container.querySelector('textarea')!.getAttribute('dir')).toBe('auto')
})

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
function typeIn(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const enter = () => act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))

test('Enter while Kothar reconnects says quietly that it can’t send yet, once, and keeps the text', () => {
  const { submit } = renderBox([], { connected: false })
  enter()
  // An empty box: nothing to say.
  expect(container.querySelector('[data-cant-send]')).toBeNull()
  typeIn('hello there')
  enter()
  enter()
  expect(submit).not.toHaveBeenCalled()
  expect(container.querySelectorAll('[data-cant-send]')).toHaveLength(1)
  expect(container.querySelector('[data-cant-send]')!.textContent).toBe('Can’t send until Kothar reconnects. Your message stays here.')
  expect(box().value).toBe('hello there')
  // Back online, the line goes.
  renderBox([], { connected: true })
  expect(container.querySelector('[data-cant-send]')).toBeNull()
})
