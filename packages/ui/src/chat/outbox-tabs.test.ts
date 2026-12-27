import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { CLAIM_MS, createOutbox, OUTBOX_KEY, type Tabs } from './outbox.ts'

// Duplicating a tab copies its sessionStorage, held messages and all (MDN, Window.sessionStorage). Only one of the two
// tabs may send them.

const memory = (from?: Map<string, string>) => {
  const map = new Map(from)
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), map }
}

/** A BroadcastChannel between tabs: delivered later, never to the tab that posted it. */
const channel = () => {
  const open = new Set<(event: { data: unknown }) => void>()
  return (): Tabs & { close: () => void } => {
    let own: ((event: { data: unknown }) => void) | undefined
    return {
      postMessage: (data) => {
        for (const listener of open) if (listener !== own) queueMicrotask(() => listener({ data }))
      },
      addEventListener: (_type, listener) => void open.add((own = listener)),
      close: () => void (own && open.delete(own)),
    }
  }
}

const texts = (sent: ClientMessage[]) => sent.map((m) => m.type === 'chat.send' && m.text)
const claimed = () => vi.advanceTimersByTimeAsync(CLAIM_MS)

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('a duplicated tab lets go of the held messages it copied, so only the first tab sends them', async () => {
  const tab = channel()
  const storage = memory()
  const first = createOutbox(() => storage, undefined, tab())
  await first.hold({ type: 'chat.send', chatId: 'a', text: 'one' })
  const copy = createOutbox(() => memory(storage.map), undefined, tab())
  const sent: ClientMessage[] = []
  // Online again in both tabs: the copy waits for the claim before sending anything.
  copy.flush((m) => sent.push(m))
  expect(sent).toEqual([])
  await claimed()
  expect(sent).toEqual([])
  expect(copy.all()).toEqual([])
  first.flush((m) => sent.push(m))
  expect(texts(sent)).toEqual(['one'])
})

test('a reload, with no other tab holding them, keeps and sends its held messages once claimed', async () => {
  const tab = channel()
  const storage = memory()
  const before = tab()
  await createOutbox(() => storage, undefined, before).hold({ type: 'chat.send', chatId: 'a', text: 'one' })
  before.close()
  const reloaded = createOutbox(() => storage, undefined, tab())
  const sent: ClientMessage[] = []
  reloaded.flush((m) => sent.push(m))
  await claimed()
  expect(texts(sent)).toEqual(['one'])
  expect(storage.map.has(OUTBOX_KEY)).toBe(false)
})

test("what a duplicated tab holds after it was copied is its own: kept, and kept across the copy's reload", async () => {
  const tab = channel()
  const storage = memory()
  const first = createOutbox(() => storage, undefined, tab())
  await first.hold({ type: 'chat.send', chatId: 'a', text: 'one' })
  const copyStorage = memory(storage.map)
  const copyTab = tab()
  const copy = createOutbox(() => copyStorage, undefined, copyTab)
  expect(copy.all()).toHaveLength(1)
  // Held while the claim is out: not part of the copy.
  await copy.hold({ type: 'chat.send', chatId: 'a', text: 'mine' })
  await claimed()
  expect(copy.all().map((h) => h.message.text)).toEqual(['mine'])
  // The copy reloads while the first tab still holds 'one': the copy's message has an id of its own.
  copyTab.close()
  const reloaded = createOutbox(() => copyStorage, undefined, tab())
  const sent: ClientMessage[] = []
  reloaded.flush((m) => sent.push(m))
  await claimed()
  expect(texts(sent)).toEqual(['mine'])
  expect(first.all().map((h) => h.message.text)).toEqual(['one'])
})

test('two tabs restoring the same held messages at once: exactly one keeps them', async () => {
  const tab = channel()
  const storage = memory()
  const before = tab()
  await createOutbox(() => storage, undefined, before).hold({ type: 'chat.send', chatId: 'a', text: 'one' })
  before.close()
  const a = createOutbox(() => memory(storage.map), undefined, tab())
  const b = createOutbox(() => memory(storage.map), undefined, tab())
  expect([a.all().length, b.all().length]).toEqual([1, 1])
  await claimed()
  expect(a.all().length + b.all().length).toBe(1)
})

test('a tab duplicated mid-send, the first already answered: both use one id, which the core runs once', async () => {
  const tab = channel()
  const storage = memory()
  const first = createOutbox(() => storage, undefined, tab())
  first.track({ type: 'chat.send', chatId: 'a', text: 'one', id: 'one' })
  first.land()
  const sent: ClientMessage[] = []
  first.flush((m) => sent.push(m), true)
  const copy = createOutbox(() => memory(storage.map), undefined, tab())
  copy.flush((m) => sent.push(m), true)
  first.drop('one')
  await claimed()
  expect(new Set(sent.map((m) => m.type === 'chat.send' && m.id))).toEqual(new Set(['one']))
})
