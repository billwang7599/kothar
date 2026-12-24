// @vitest-environment jsdom
// One part of the window that throws as it draws (contained.tsx): only it is replaced, with Try again, and the rest of
// the window stays. A dialog that throws shows a small sheet that Esc closes, and leaves nothing over the window.
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Dialog, Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Contained } from './contained.tsx'
import { LATE_FAILED_TEXT } from './late-failed.tsx'
import { quietWhileClosed } from './quiet.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
let logged: { mock: { calls: unknown[][] } }
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const NO_MOTION = { duration: 0 }
const render = (children: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={NO_MOTION}>
          <Tooltip.Provider>{children}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text)

// Throws while `broken.now` is set: a message, card or dialog of a shape it can't draw.
const broken = { now: true }
function Piece({ name }: { name: string }): ReactNode {
  if (broken.now) throw new Error(`${name} had an unexpected shape`)
  return <p>{name} drawn</p>
}

function Window({ chat }: { chat: string }) {
  return (
    <div>
      <nav>Sidebar</nav>
      <Contained key={chat} text="This chat couldn't be shown.">
        <Piece name={chat} />
      </Contained>
      <textarea defaultValue="a long unsent message" />
    </div>
  )
}

test('a part that throws shows its notice in its place, logs the error, and everything around it stays', () => {
  broken.now = true
  render(<Window chat="c1" />)
  expect(host.textContent).toContain('Sidebar')
  expect(host.querySelector('textarea')?.value).toBe('a long unsent message')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("This chat couldn't be shown.")
  expect(logged.mock.calls.flat().some((e: unknown) => String(e).includes('c1 had an unexpected shape'))).toBe(true)
})

test('Try again draws it again: once it can be drawn, it is', () => {
  broken.now = true
  render(<Window chat="c1" />)
  broken.now = false
  act(() => button('Try again')!.click())
  expect(host.textContent).toContain('c1 drawn')
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

test('another chat starts afresh: switching away from a broken one draws the next', () => {
  broken.now = true
  render(<Window chat="c1" />)
  broken.now = false
  render(<Window chat="c2" />)
  expect(host.textContent).toContain('c2 drawn')
  expect(host.querySelector('[role="alert"]')).toBeNull()
})

test("a dialog that throws as it opens shows the small sheet; Esc closes the dialog and leaves the window usable", () => {
  type Props = { open: boolean; close: () => void }
  function Broken({ open, close }: Props) {
    return (
      <Dialog.Root open={open} onOpenChange={(o) => o || close()}>
        <Dialog.Portal>
          <Dialog.Content aria-describedby={undefined}>
            <Dialog.Title>Settings</Dialog.Title>
            <Piece name="dialog" />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    )
  }
  const Quiet = quietWhileClosed(Broken, (p) => p.open)
  let closes = 0
  function App() {
    const [open, setOpen] = useState(true)
    return (
      <div>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <Quiet
          open={open}
          close={() => {
            closes++
            setOpen(false)
          }}
        />
      </div>
    )
  }
  broken.now = true
  render(<App />)
  const sheet = document.querySelector('[role="alertdialog"][data-late-failed]')
  expect(sheet?.textContent).toContain(LATE_FAILED_TEXT)
  act(() => {
    ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(closes).toBe(1)
  expect(document.querySelector('[data-late-failed]')).toBeNull()
  // Nothing left over the window: no overlay, and clicks reach it again.
  expect(document.body.style.pointerEvents).not.toBe('none')
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  // Opened again once it can draw, it does.
  broken.now = false
  act(() => button('Open')!.click())
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('dialog drawn')
})

test('a dialog that throws while closed draws nothing over the window', () => {
  const Quiet = quietWhileClosed(({ open }: { open: boolean }) => (open ? null : <Piece name="closed" />), (p) => p.open)
  broken.now = true
  render(
    <div>
      <nav>Sidebar</nav>
      <Quiet open={false} />
    </div>,
  )
  expect(host.textContent).toBe('Sidebar')
  expect(document.querySelector('[data-late-failed]')).toBeNull()
})
