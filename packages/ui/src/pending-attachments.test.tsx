// @vitest-environment jsdom
// Files waiting in a message box are there after a reload, whatever their size, or the user is told at once they won't be.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AttachmentDeps } from './chat/use-attachments.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// The window's IndexedDB, which jsdom doesn't have; it carries over a reload.
const kept = vi.hoisted(() => ({ files: new Map<string, Blob>(), full: false }))
vi.mock('./chat/kept-uploads.ts', () => ({
  keptUploads: {
    keep: async (id: string, file: Blob) => !kept.full && !!kept.files.set(id, file),
    forget: (id: string) => void kept.files.delete(id),
    get: async (id: string) => kept.files.get(id),
  },
}))

const MB = 1_000_000
let host: HTMLDivElement
let root: Root
let toasts: { message: string }[]
beforeEach(() => {
  localStorage.clear()
  kept.files.clear()
  kept.full = false
  toasts = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

/** The window as it starts, or after a reload: fresh modules, the same storage. offline: every upload fails. */
async function open(offline = false) {
  vi.resetModules()
  const { setToastSink } = await import('./controls.tsx')
  setToastSink((toast) => toasts.push(toast))
  const { useAttachments, uploadOf } = await import('./chat/use-attachments.ts')
  const { keptUploads } = await import('./chat/kept-uploads.ts')
  const uploads: Blob[] = []
  const deps: AttachmentDeps = {
    upload: (file) => {
      uploads.push(file)
      const id = String(uploads.length).padStart(32, '0')
      return { done: offline ? Promise.reject(new Error('Upload failed')) : Promise.resolve({ id, size: file.size }), abort: () => {} }
    },
    drop: () => {},
    confirm: async () => true,
    keeper: keptUploads,
  }
  const box = async (chatId: string) => {
    const hook = {} as { current: ReturnType<typeof useAttachments> }
    function Box() {
      hook.current = useAttachments(() => {}, undefined, deps, chatId)
      return null
    }
    await act(async () => root.render(<Box key={chatId} />))
    /** What a message sent now would carry. */
    const ready = () => hook.current.pending.map((p) => [p.name, p.size, uploadOf(p) && 'ready'])
    return { hook, ready }
  }
  return { box, uploads, drafts: await import('./drafts.ts'), pending: await import('./pending-attachments.ts') }
}
const picture = (name: string, size: number) => new File([new Uint8Array(size).fill(7)], name, { type: 'image/png' })
const settled = (check: () => void) => act(() => vi.waitFor(check, 5000))

test.each([false, true])('a 3 MB picture is there after a reload, ready to send, with no upload (connection lost: %s)', async (offline) => {
  const before = await (await open(offline)).box('c1')
  await act(() => before.hook.current.attach([picture('shot.png', 3 * MB)]))
  expect(before.ready()).toEqual([['shot.png', 3 * MB, 'ready']])
  const window = await open(offline)
  const after = await window.box('c1')
  await settled(() => expect(after.ready()).toEqual([['shot.png', 3 * MB, 'ready']]))
  expect(window.uploads).toEqual([])
  expect(toasts).toEqual([])
})

test('small files that pass the limit together are all there after a reload', async () => {
  const files = ['a.png', 'b.png', 'c.png'].map((name) => picture(name, MB))
  const before = await (await open()).box('c1')
  await act(() => before.hook.current.attach(files))
  const after = await (await open()).box('c1')
  await settled(() => expect(after.ready()).toEqual(files.map((f) => [f.name, MB, 'ready'])))
})

test('a message taken back with × keeps its 3 MB picture through a reload', async () => {
  await open()
  const { putBack } = await import('./chat/take-back.ts')
  putBack('c1', { text: 'look', attachments: [{ name: 'shot.png', mimeType: 'image/png', base64: btoa('x'.repeat(3 * MB)) }] })
  const after = await (await open()).box('c1')
  await settled(() => expect(after.ready()).toEqual([['shot.png', 3 * MB, 'ready']]))
})

test('one set aside, then brought back after a reload, has its picture', async () => {
  const before = await open()
  const { putBack } = await import('./chat/take-back.ts')
  before.drafts.saveDraft('c1', 'typing')
  putBack('c1', { text: 'look', attachments: [{ name: 'shot.png', mimeType: 'image/png', base64: btoa('x'.repeat(3 * MB)) }] })
  const window = await open()
  const after = await window.box('c1')
  expect(after.ready()).toEqual([])
  act(() => void window.drafts.takeStashedDraft('c1'))
  await settled(() => expect(after.ready()).toEqual([['shot.png', 3 * MB, 'ready']]))
})

/** As a browser's: about 5 million characters in all. */
function limitStorage(chars: number) {
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    const others = Object.keys(localStorage).reduce((sum, k) => sum + (k === key ? 0 : k.length + localStorage.getItem(k)!.length), 0)
    if (others + key.length + value.length > chars) throw new DOMException('full', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
}

test('files waiting in many chats are all there after a reload, uploaded ones too', async () => {
  limitStorage(5_000_000)
  const before = await open()
  const chats = ['c1', 'c2', 'c3', 'c4', 'c5']
  for (const chat of chats) {
    const { hook } = await before.box(chat)
    await act(() => hook.current.attach([picture(`${chat}.png`, 1.4 * MB)]))
  }
  const big = await before.box('c6')
  await act(() => big.hook.current.attach([picture('big.png', 11 * MB)]))
  const window = await open()
  for (const chat of chats) {
    const { ready } = await window.box(chat)
    await settled(() => expect(ready()).toEqual([[`${chat}.png`, 1.4 * MB, 'ready']]))
  }
  expect((await window.box('c6')).ready()).toEqual([['big.png', 11 * MB, 'ready']])
  expect(window.uploads).toEqual([])
})

test('with storage nearly full of other things, the contents go to the keeper and the names are still saved', async () => {
  limitStorage(100_000)
  const before = await (await open()).box('c1')
  await act(() => before.hook.current.attach([picture('small.png', 200_000)]))
  const after = await (await open()).box('c1')
  await settled(() => expect(after.ready()).toEqual([['small.png', 200_000, 'ready']]))
  expect(toasts).toEqual([])
})

test.each(['the names', 'the contents'])('with no room for %s, the user is told once, and it can still be sent', async (what) => {
  if (what === 'the names') limitStorage(10)
  else kept.full = true
  const { hook, ready } = await (await open()).box('c1')
  await act(() => hook.current.attach([picture('shot.png', 3 * MB)]))
  await act(() => hook.current.attach([picture('tiny.png', 10)]))
  expect(toasts.filter((t) => t.message === 'Couldn’t save shot.png')).toHaveLength(1)
  expect(ready()).toEqual([['shot.png', 3 * MB, 'ready'], ['tiny.png', 10, 'ready']])
})

test('nothing is kept of a file once it is removed, sent, or its set-aside draft is let go of', async () => {
  const window = await open()
  const { hook } = await window.box('c1')
  await act(() => hook.current.attach([picture('shot.png', 3 * MB)]))
  expect(kept.files.size).toBe(1)
  act(() => hook.current.unattach(hook.current.pending))
  expect(kept.files.size).toBe(0)
  await act(() => hook.current.attach([picture('shot.png', 3 * MB)]))
  act(() => hook.current.sent(hook.current.pending))
  expect(kept.files.size).toBe(0)
  const { pendingFrom } = await import('./chat/use-attachments.ts')
  window.drafts.stashDraft('c1', { text: 'oldest', quotes: [] }, pendingFrom([{ name: 'shot.png', mimeType: 'image/png', base64: btoa('x'.repeat(3 * MB)) }]))
  expect(kept.files.size).toBe(1)
  for (let i = 0; i < 20; i++) window.drafts.stashDraft('c1', { text: `draft ${i}`, quotes: [] })
  expect(kept.files.size).toBe(0)
})
