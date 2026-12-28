// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Attachment, ClientMessage, ContextItem } from '@kothar/core/shared'
import { FILES_SHOWN, FILES_UNFOLDED, SentAttachment, SentAttachments } from './chat/attachments.tsx'
import { forgetFolds } from './chat/folds.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const space: ChatView = {
  id: 'space',
  name: 'Space',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const video: Attachment = {
  name: '20261110_screen_recording_final.mp4',
  size: 5_000,
  mimeType: 'video/mp4',
  path: 'attachments/20261110_screen_recording_final.mp4',
}
const image: Attachment = { name: 'shot.png', size: 50_000, mimeType: 'image/png', path: 'attachments/shot.png' }

let root: Root
let host: HTMLDivElement
let sent: ClientMessage[]

beforeEach(() => {
  sent = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  forgetFolds()
})

function render(attachment: Attachment, contextItems: ContextItem[] = [], delay = 0) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={delay}>
            <SentAttachment
              chat={space}
              attachment={attachment}
              contextItems={contextItems}
              connected
              send={(m) => sent.push(m)}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

test('a sent picture seen before keeps its room while it loads again, so a chat opened again ends where it did', () => {
  const img = () => host.querySelector('img')!
  render(image)
  expect(img().style.height).toBe('')
  // Its size as the browser draws it, which jsdom doesn't.
  Object.assign(img().style, { width: '240px', height: '160px' })
  act(() => img().dispatchEvent(new Event('load')))
  // Another space, then back.
  act(() => root.unmount())
  root = createRoot(host)
  render(image)
  expect([img().style.width, img().style.height]).toEqual(['240px', '160px'])
  // In again, it's sized by its own shape, as at first.
  act(() => img().dispatchEvent(new Event('load')))
  expect(img().style.height).toBe('')
})

test('Open on a file chip opens its preview', () => {
  render(video)
  act(() => button(`Open ${video.name}`).click())
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe(video.name)
})

test('Pin on a file chip adds it to the chat context, and Unpin takes it out', () => {
  render(video)
  act(() => button(`Pin ${video.name}`).click())
  expect(sent).toEqual([{ type: 'context.add', chatId: 'space', section: 'files', path: video.path }])
  sent = []
  render(video, [{ section: 'files', path: video.path, from: 'space', text: '' }])
  act(() => button(`Unpin ${video.name}`).click())
  expect(sent).toEqual([{ type: 'context.remove', chatId: 'space', section: 'files', path: video.path }])
})

// The size and the buttons share one grid cell, each fading in as the other fades out. Anything below opacity 1
// paints above its in-flow siblings, so on hover the faded-out size sat on top of the buttons and took their clicks.
// jsdom doesn't paint, so this checks that every faded-out layer is click-through instead.
test('on a file chip, the size under the buttons never takes their clicks, and hidden buttons take none', () => {
  render(video)
  const actions = button(`Open ${video.name}`).parentElement!
  const size = actions.previousElementSibling!
  expect(size.textContent).toBe('5 KB')
  expect(size.classList).toContain('pointer-events-none')
  // The buttons stack above the size, so a click on their spot reaches them whichever is fading.
  expect(actions.classList).toContain('relative')
  expect(actions.classList).toContain('z-1')
})

// The browser doesn't always have :hover when a click lands (the first click into the window, after the preview closes
// under a still pointer, a tap), and buttons that were click-through until hovered let that click fall to the chip.
test('a file chip’s Open and Pin take a click without a hover first, and show on touch screens', () => {
  render(video)
  const open = button(`Open ${video.name}`)
  const pin = button(`Pin ${video.name}`)
  const actions = open.parentElement!
  for (const b of [open, pin]) {
    for (let at: Element | null = b; at && at !== host; at = at.parentElement) expect(at.classList).not.toContain('pointer-events-none')
  }
  expect(actions.classList).toContain('opacity-0')
  expect(actions.classList).toContain('[@media(hover:none)]:opacity-100')
  expect(actions.previousElementSibling!.classList).toContain('[@media(hover:none)]:opacity-0')
  act(() => pin.click())
  expect(sent).toEqual([{ type: 'context.add', chatId: 'space', section: 'files', path: video.path }])
})

// A click focuses Open or Pin (and the preview hands focus back to Open on close), so focus-within kept the buttons up
// after the pointer left, as it did the sidebar's ⋯. Only keyboard focus (:focus-visible) may reveal them.
test('after a mouse click, a file chip’s Open and Pin fade with the pointer; keyboard focus still shows them', () => {
  render(video)
  const actions = button(`Open ${video.name}`).parentElement!
  const size = actions.previousElementSibling!
  const chip = actions.closest('.group\\/file')!
  const all = [chip, ...chip.querySelectorAll('*')].flatMap((e) => [...e.classList])
  expect(all.filter((c) => c.includes('focus-within'))).toEqual([])
  expect(actions.classList).toContain('group-has-[:focus-visible]/file:opacity-100')
  expect(size.classList).toContain('group-has-[:focus-visible]/file:opacity-0')
  // While its preview is open, the buttons stay up so the user sees where focus returns.
  expect(actions.classList).toContain('has-data-[state=open]:opacity-100')
})

// Bill's chip read "5f767441-841a-4e70-…" with the extension gone; the cut now falls in the middle.
test('a long file name keeps its end and extension in sight, and its text stays whole', () => {
  const zip: Attachment = {
    name: '5f767441-841a-4e70-a1f9-4728-84fe-6e962f8344c1.zip',
    size: 2_000,
    mimeType: 'application/zip',
    path: 'attachments/5f767441.zip',
  }
  render(zip)
  const end = [...document.querySelectorAll('span.shrink-0')].find((e) => e.textContent === '4c1.zip')!
  expect(end).toBeDefined()
  const start = end.previousElementSibling!
  expect(start.classList).toContain('truncate')
  expect(start.textContent + end.textContent).toBe(zip.name)
  // A short name isn't split.
  render({ ...zip, name: 'notes.zip', path: 'attachments/notes.zip' })
  expect([...document.querySelectorAll('span.shrink-0')].some((e) => e.textContent?.endsWith('.zip'))).toBe(false)
})

test('a file chip has room to breathe: padded, growing with its lines, and its buttons a real size', () => {
  render(video)
  const chip = button(`Open ${video.name}`).closest('.rounded-lg')!
  expect(chip.classList).toContain('px-12')
  expect(chip.classList).toContain('py-8')
  expect([...chip.classList].some((c) => /^h-\d+$/.test(c))).toBe(false)
  expect(button(`Open ${video.name}`).classList).toContain('h-20')
  expect(button(`Open ${video.name}`).parentElement!.classList).toContain('gap-4')
})

test('clicking an image opens it full size; its only hover action adds it to the context', () => {
  render(image)
  expect(button(`Open ${image.name}`)).toBeNull()
  expect(button(`Pin ${image.name}`)).toBeNull()
  const add = button(`Add to context: ${image.name}`)
  expect(add.textContent).toBe('Add to context')
  const overlay = add.closest('span.absolute')!
  // Hidden at rest but clickable, as every hover-revealed control is.
  expect(overlay.classList).toContain('opacity-0')
  expect(overlay.classList).not.toContain('pointer-events-none')
  act(() => add.click())
  expect(sent).toEqual([{ type: 'context.add', chatId: 'space', section: 'files', path: image.path }])
  expect(document.querySelector('[role="dialog"]')).toBeNull()

  const thumbnail = button(`Open ${image.name} full size`)
  expect(thumbnail.classList).toContain('cursor-zoom-in')
  act(() => thumbnail.click())
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe(image.name)
  expect(document.querySelector('[role="dialog"] img')?.getAttribute('src')).toBe(thumbnail.querySelector('img')!.getAttribute('src'))
})

test('a pinned image offers Remove from context, on hover and in the full-size view', () => {
  render(image, [{ section: 'files', path: image.path, from: 'space', text: '' }])
  expect(document.querySelector('[aria-label="Pinned to the context"]')).not.toBeNull()
  act(() => button(`Remove from context: ${image.name}`).click())
  expect(sent).toEqual([{ type: 'context.remove', chatId: 'space', section: 'files', path: image.path }])
  sent = []
  act(() => button(`Open ${image.name} full size`).click())
  const inDialog = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (b) => b.textContent === 'Remove from context',
  )!
  act(() => inDialog.click())
  expect(sent).toEqual([{ type: 'context.remove', chatId: 'space', section: 'files', path: image.path }])
})

test('Escape closes an image opened full size', () => {
  render(image)
  act(() => button(`Open ${image.name} full size`).click())
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  // Closed, and fading out: jsdom never ends the exit animation.
  expect(document.querySelector('[role="dialog"]')?.getAttribute('data-state') ?? 'closed').toBe('closed')
})

// jsdom lays nothing out and has no stylesheet, so the name's box is told it's cut.
const cutName = () => {
  const name = host.querySelector<HTMLElement>('.truncate')!
  name.style.overflow = 'hidden'
  Object.defineProperty(name, 'scrollWidth', { value: 300 })
  return name
}
const tips = () => [...document.querySelectorAll('[data-radix-popper-content-wrapper]')].map((e) => e.querySelector('[data-state]')?.firstChild?.nextSibling?.firstChild?.textContent)
const point = (at: Element, type = 'pointermove', related?: Element) =>
  act(async () => void at.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', relatedTarget: related ?? null })))
const tick = () => act(async () => void (await vi.advanceTimersByTimeAsync(50)))

test('hovering Pin shows Pin’s tooltip alone, and the name’s comes once the pointer is back on the file', async () => {
  vi.useFakeTimers()
  try {
    render(video)
    const name = cutName()
    const pin = button(`Pin ${video.name}`)
    await point(pin)
    await tick()
    expect(tips()).toEqual(["Add to this chat's context, for every message"])
    await point(pin, 'pointerout', name)
    await point(name)
    await tick()
    expect(tips()).toEqual([video.name])
    // And from the name onto Pin.
    await point(name, 'pointerout', pin)
    await point(pin)
    await tick()
    expect(tips()).toEqual(["Add to this chat's context, for every message"])
  } finally {
    vi.useRealTimers()
  }
})

test('a pointer that crosses a file’s name on its way to Pin never shows the name’s tooltip', async () => {
  vi.useFakeTimers()
  try {
    render(video, [], 600)
    const name = cutName()
    const pin = button(`Pin ${video.name}`)
    await point(name)
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    await point(name, 'pointerout', pin)
    await point(pin)
    await act(async () => void (await vi.advanceTimersByTimeAsync(400)))
    expect(tips()).toEqual([])
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    expect(tips()).toEqual(["Add to this chat's context, for every message"])
  } finally {
    vi.useRealTimers()
  }
})

const files = (n: number): Attachment[] => Array.from({ length: n }, (_, i) => (i % 2 ? { ...image, name: `shot ${i}.png`, path: `attachments/${i}.png` } : { ...video, name: `clip ${i}.mp4`, path: `attachments/${i}.mp4` }))
const renderAll = (attachments: Attachment[]) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <SentAttachments chat={space} attachments={attachments} contextItems={[]} connected send={() => {}} />
      </Tooltip.Provider>,
    ),
  )
const shownFiles = () => host.querySelectorAll('.group\\/file').length
const fold = () => host.querySelector<HTMLButtonElement>('button[aria-expanded]:not([aria-haspopup])')

test('a message with many files shows the first few, and all of them on asking', () => {
  renderAll(files(60))
  expect(shownFiles()).toBe(FILES_SHOWN)
  expect(fold()!.textContent).toBe('Show all 60 files')
  expect(fold()!.getAttribute('aria-expanded')).toBe('false')
  const pressed = fold()!
  pressed.focus()
  act(() => pressed.click())
  expect(shownFiles()).toBe(60)
  expect(fold()!.textContent).toBe('Show less')
  expect(fold()!.getAttribute('aria-expanded')).toBe('true')
  // The same button, after the files, so the keyboard's place is kept.
  expect(document.activeElement).toBe(fold())
  // Still open when the row leaves the page and comes back.
  act(() => root.unmount())
  root = createRoot(host)
  renderAll(files(60))
  expect(shownFiles()).toBe(60)
  act(() => fold()!.click())
  expect(shownFiles()).toBe(FILES_SHOWN)
})

test('a message with a handful of files shows them all, with no button', () => {
  renderAll(files(FILES_UNFOLDED))
  expect(shownFiles()).toBe(FILES_UNFOLDED)
  expect(fold()).toBeNull()
})
