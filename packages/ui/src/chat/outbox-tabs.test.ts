import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage, Upload } from '@kothar/core/shared'
import { BOX_KEY, LEGACY_KEY, TAB_KEY } from './held-box.ts'
import { STALE_MS } from './outbox-adopt.ts'
import { createOutbox, SLOW_MS } from './outbox.ts'
import { fakeWindows } from './test-windows.ts'

// What a window holds outlives it: a reload, closing it, a crash. Whatever windows are open or opened then, each message
// is sent once, or shows as waiting; never twice, never gone.

const message = (text: string, attachments?: Upload[]) => ({ type: 'chat.send' as const, chatId: 'a', text, id: text, ...(attachments && { attachments }) })
const picture = (size = 5000): Upload => ({ name: 'shot.png', mimeType: 'image/png', base64: 'A'.repeat(size) })

type Windows = ReturnType<typeof fakeWindows>
type Window = ReturnType<Windows['open']>
type Outbox = ReturnType<typeof createOutbox>

let sent: string[]
let whole: ClientMessage[]
beforeEach(() => {
  sent = []
  whole = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  // Node's own timer, which fake ones don't move.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const stop = new AbortController()
    setTimeout(() => stop.abort(new DOMException('Timed out', 'TimeoutError')), ms)
    return stop.signal
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The page of a window, shown. */
const page = (window: Window) => {
  const box = createOutbox(window.load())
  box.all()
  return box
}
/** Online and connected, to a core that never answers. */
const online = (...boxes: Outbox[]) => {
  for (const box of boxes) {
    box.look()
    box.flush((m) => m.type === 'chat.send' && (whole.push(m), sent.push(m.text)), true)
  }
}
/** Until every claim is settled, one way or the other. */
const settled = async () => {
  await import('./outbox-adopt.ts')
  await vi.advanceTimersByTimeAsync(1000)
}
const texts = (box: Outbox) => box.all().map((h) => h.message.text)
/** A window that held these and is gone: closed by the user, or crashed. */
const left = async (windows: Windows, held: ReturnType<typeof message>[], how: 'closed' | 'crashed' = 'closed') => {
  const window = windows.open()
  const box = page(window)
  for (const m of held) await box.hold(m)
  if (how === 'closed') box.leave()
  window.close()
  return window
}

describe.each([['with Web Locks', true], ['without them (plain http)', false]])('%s', (_, locks) => {
  test('a window closed while offline: the next one sends what it held, once, in order', async () => {
    const windows = fakeWindows({ locks })
    await left(windows, [message('one'), message('two')])
    const box = page(windows.open())
    online(box)
    await settled()
    expect(sent).toEqual(['one', 'two'])
    online(box)
    expect(sent).toHaveLength(2)
    for (const text of texts(box)) box.drop(text)
    expect(windows.local.map.size).toBe(0)
  })

  test('opened again while still offline, it waits in view, and goes before one written since', async () => {
    const windows = fakeWindows({ locks })
    await left(windows, [message('one')])
    const box = page(windows.open())
    // Before it's settled: nothing written now may overtake it.
    expect(box.waiting()).toBe(true)
    await box.hold(message('two'))
    await settled()
    expect(box.all()).toMatchObject([{ message: { text: 'one' }, back: 'sends' }, { message: { text: 'two' } }])
    online(box)
    expect(sent).toEqual(['one', 'two'])
  })

  test('closed again and again before it could go, it’s still there', async () => {
    const windows = fakeWindows({ locks })
    await left(windows, [message('one')])
    for (let i = 0; i < 3; i++) {
      const window = windows.open()
      const box = page(window)
      await settled()
      expect(texts(box)).toEqual(['one'])
      box.leave()
      window.close()
    }
    online(page(windows.open()))
    await settled()
    expect(sent).toEqual(['one'])
  })

  test('two windows opened at once: one of them sends it', async () => {
    const windows = fakeWindows({ locks })
    await left(windows, [message('one')])
    const [a, b] = [page(windows.open()), page(windows.open())]
    online(a, b)
    await settled()
    expect(sent).toEqual(['one'])
    expect(a.all().length + b.all().length).toBe(1)
  })

  test('the second opened while the first is still asking: one of them sends it', async () => {
    const windows = fakeWindows({ locks })
    await left(windows, [message('one')])
    // Ids start with the time, and the lower keeps it: the later window has the lower one here, its clock being behind.
    const a = page(windows.open())
    await import('./outbox-adopt.ts')
    await vi.advanceTimersByTimeAsync(100)
    vi.setSystemTime(Date.now() - 60_000)
    const b = page(windows.open())
    online(a, b)
    await settled()
    expect(sent).toEqual(['one'])
  })

  test('a window opened beside one still open leaves its messages alone, until that one closes', async () => {
    const windows = fakeWindows({ locks })
    const first = windows.open()
    const a = page(first)
    await a.hold(message('one'))
    const b = page(windows.open())
    online(b)
    await settled()
    expect([sent, texts(a), texts(b)]).toEqual([[], ['one'], []])
    // Nothing has to happen in the other for it to go.
    a.leave()
    first.close()
    await settled()
    await settled()
    expect(sent).toEqual(['one'])
  })

  test('a reload keeps them, shown at once, and sends them once', async () => {
    const windows = fakeWindows({ locks })
    const window = windows.open()
    const before = page(window)
    await before.hold(message('one'))
    before.leave()
    const box = page(window)
    expect(texts(box)).toEqual(['one'])
    online(box)
    expect(sent).toEqual([])
    await settled()
    expect(sent).toEqual(['one'])
  })

  test('a duplicated tab lets go of what it copied; what it holds after is its own, over its reload too', async () => {
    const windows = fakeWindows({ locks })
    const window = windows.open()
    const first = page(window)
    await first.hold(message('one'))
    const copied = window.duplicate()
    const copy = page(copied)
    await copy.hold(message('mine'))
    online(copy)
    await settled()
    expect([sent, texts(first)]).toEqual([['mine'], ['one']])
    copy.leave()
    const reloaded = page(copied)
    await settled()
    expect([texts(first), texts(reloaded)]).toEqual([['one'], ['mine']])
    online(first)
    await settled()
    expect(sent).toEqual(['mine', 'one'])
  })

  test('one taken back while it’s being settled doesn’t come back', async () => {
    const windows = fakeWindows({ locks })
    const window = windows.open()
    const before = page(window)
    await before.hold(message('one'))
    before.leave()
    const box = page(window)
    expect(box.drop('one')).toBe(true)
    online(box)
    await settled()
    expect([sent, texts(box), windows.local.map.size]).toEqual([[], [], 0])
  })

  test('one the core may already have goes again under its own id', async () => {
    const windows = fakeWindows({ locks })
    const window = windows.open()
    const before = page(window)
    before.track(message('one'))
    before.leave()
    window.close()
    online(page(windows.open()))
    await settled()
    expect(whole).toEqual([message('one')])
  })

  test('written more than a day ago, it shows but doesn’t go by itself; a newer one does', async () => {
    const windows = fakeWindows({ locks })
    await left(windows, [message('old')])
    vi.setSystemTime(Date.now() + STALE_MS)
    await left(windows, [message('new')])
    vi.setSystemTime(Date.now() + 1)
    const window = windows.open()
    const box = page(window)
    online(box)
    await settled()
    expect([sent, box.waiting()]).toEqual([['new'], false])
    expect(box.all()[0]).toMatchObject({ message: { text: 'old' }, back: 'waits' })
    // Nor after a reload, and × takes it back.
    box.leave()
    const reloaded = page(window)
    online(reloaded)
    await settled()
    expect(sent.filter((text) => text === 'old')).toEqual([])
    expect(reloaded.drop('old')).toBe(true)
  })

  test('its pictures come with it, in order, those too big for localStorage too', async () => {
    const windows = fakeWindows({ locks, room: 1_500_000 })
    const [small, big] = [picture(), picture(1_100_000)]
    await left(windows, [message('small', [small]), message('big', [big]), message('after')])
    expect([...windows.files.keys()]).toContain('big')
    const box = page(windows.open())
    online(box)
    await settled()
    expect(whole).toEqual([message('small', [small]), message('big', [big]), message('after')])
    for (const text of ['small', 'big', 'after']) box.drop(text)
    expect([windows.files.size, windows.local.map.size]).toEqual([0, 0])
  })

  test('a picture gone by then isn’t sent without: its message is lost, and stays so', async () => {
    const windows = fakeWindows({ locks })
    await left(windows, [message('look', [picture(1_100_000)]), message('after')])
    windows.files.clear()
    const window = windows.open()
    const box = page(window)
    online(box)
    await settled()
    expect([sent, box.all()[0]]).toMatchObject([['after'], { message: { text: 'look' }, names: ['shot.png'], lost: true }])
    box.leave()
    const reloaded = page(window)
    await settled()
    expect(reloaded.all()[0]).toMatchObject({ lost: true })
  })

  test('held by Kothar 0.6.3 in sessionStorage, it’s picked up after the update', async () => {
    const windows = fakeWindows({ locks })
    const window = windows.open()
    window.session.setItem(LEGACY_KEY, JSON.stringify([{ id: 'one', message: message('one') }]))
    window.session.setItem(TAB_KEY, 'old')
    const box = page(window)
    expect(texts(box)).toEqual(['one'])
    online(box)
    await settled()
    expect(sent).toEqual(['one'])
    // 0.6.3 would find nothing of it to send again.
    expect(window.session.map.has(LEGACY_KEY)).toBe(false)
  })

  test('held by Kothar 0.6.3 in a tab still open, a duplicate of it lets go of its copy', async () => {
    const windows = fakeWindows({ locks })
    const old = windows.open()
    const { tabs } = old.load()
    // As 0.6.3 answers.
    tabs!.addEventListener('message', ({ data }) => {
      const ask = data as { kind: string; tab: string; from: string }
      if (ask.kind === 'ask' && ask.tab === 'old') tabs!.postMessage({ kind: 'have', tab: 'old', to: ask.from })
    })
    old.session.setItem(LEGACY_KEY, JSON.stringify([{ id: 'one', message: message('one') }]))
    old.session.setItem(TAB_KEY, 'old')
    const copy = old.duplicate()
    const box = page(copy)
    online(box)
    await settled()
    expect([sent, texts(box), copy.session.map.has(LEGACY_KEY)]).toEqual([[], [], false])
  })
})

test('a reload beside another open window keeps its messages', async () => {
  const windows = fakeWindows()
  const window = windows.open()
  const before = page(window)
  await before.hold(message('one'))
  const other = page(windows.open())
  await settled()
  before.leave()
  const box = page(window)
  await settled()
  await settled()
  expect([texts(box), texts(other)]).toEqual([['one'], []])
})

test('a crashed window’s messages go from the next one: the browser let go of its lock', async () => {
  const windows = fakeWindows()
  await left(windows, [message('one')], 'crashed')
  online(page(windows.open()))
  await settled()
  expect(sent).toEqual(['one'])
})

test('a frozen background window keeps its messages: its lock says it’s open', async () => {
  const windows = fakeWindows()
  const window = windows.open()
  const a = page(window)
  await a.hold(message('one'))
  window.freeze()
  const b = page(windows.open())
  online(b)
  await settled()
  expect([sent, texts(b)]).toEqual([[], []])
})

test('the page before a reload takes a moment to let go of its lock', async () => {
  const windows = fakeWindows()
  const window = windows.open()
  const before = page(window)
  await before.hold(message('one'))
  // The next page, started while the one before is still there.
  const next = window.duplicate()
  const box = page(next)
  online(box)
  await import('./outbox-adopt.ts')
  await vi.advanceTimersByTimeAsync(100)
  expect(sent).toEqual([])
  window.close()
  await settled()
  expect(sent).toEqual(['one'])
})

test('without locks, silence alone is no proof: the message shows and waits, and the frozen window lets go of it', async () => {
  const windows = fakeWindows({ locks: false })
  const window = windows.open()
  const a = page(window)
  await a.hold(message('one'))
  window.freeze()
  const b = page(windows.open())
  online(b)
  await settled()
  expect([sent, b.all()]).toMatchObject([[], [{ message: { text: 'one' }, back: 'waits' }]])
  online(a)
  expect([sent, texts(a)]).toEqual([[], []])
})

test('without locks, one a crashed window had handed over goes again under its id: the core tells a repeat', async () => {
  const windows = fakeWindows({ locks: false })
  const window = windows.open()
  const before = page(window)
  before.track(message('one'))
  await vi.advanceTimersByTimeAsync(SLOW_MS)
  window.close()
  const box = page(windows.open())
  online(box)
  await settled()
  expect(whole).toEqual([message('one')])
  box.drop('one')
  expect(box.all()).toEqual([])
})

test('storage cleared under an open window: it still sends what it holds', async () => {
  const windows = fakeWindows({ locks: false })
  const window = windows.open()
  const box = page(window)
  await box.hold(message('one'))
  windows.local.map.clear()
  window.session.map.clear()
  online(box)
  expect(sent).toEqual(['one'])
})

test('a tab the browser reopens after another window sent its message doesn’t send it again', async () => {
  const windows = fakeWindows()
  const closed = await left(windows, [message('one')])
  const box = page(windows.open())
  online(box)
  await settled()
  box.drop('one')
  const reopened = page(closed)
  online(reopened)
  await settled()
  expect([sent, texts(reopened)]).toEqual([['one'], []])
})

test('the core that answers now is the one that counts, however early the first try was', async () => {
  const windows = fakeWindows()
  await left(windows, [message('one')])
  const box = page(windows.open())
  // Before the snapshot, which says it answers.
  box.flush(() => false)
  box.flush((m) => m.type === 'chat.send' && sent.push(m.text), true)
  await settled()
  expect(sent).toEqual(['one'])
  // Kept until the answer.
  expect(box.all()).toMatchObject([{ flying: true }])
})

test('a message that can’t be kept says so, and still sends while the window is open', async () => {
  const windows = fakeWindows({ room: 1000 })
  const kept = windows.open().load()
  const box = createOutbox({ ...kept, parked: { put: () => Promise.reject(new Error('no room')), get: async () => undefined, drop: () => {} } })
  expect(await box.hold(message('look', [picture()]))).toBe(false)
  // The words are kept all the same.
  expect([...windows.local.map.values()].join()).toContain('look')
  expect(await box.hold(message('ok'))).toBe(true)
  online(box)
  expect(whole).toEqual([message('look', [picture()]), message('ok')])
})

test('the page going mid-send with a big picture: the words are saved at once, and it goes again whole', async () => {
  const windows = fakeWindows({ room: 1000 })
  const window = windows.open()
  const before = page(window)
  before.track(message('look', [picture()]))
  before.leave()
  expect([...windows.local.map.values()].join()).toContain('look')
  await vi.waitFor(() => expect(windows.files.size).toBe(1))
  window.close()
  const box = page(windows.open())
  online(box)
  await settled()
  expect(whole).toEqual([message('look', [picture()])])
  box.drop('look')
  expect(windows.files.size).toBe(0)
})

test('taking back a held picture message lets go of its parked picture', async () => {
  const windows = fakeWindows({ room: 1000 })
  const box = page(windows.open())
  await box.hold(message('look', [picture()]))
  expect(windows.files.size).toBe(1)
  box.drop('look')
  expect(windows.files.size).toBe(0)
})

test('one the socket closed on stays', async () => {
  const box = page(fakeWindows().open())
  await box.hold(message('one'))
  box.flush(() => false)
  expect(texts(box)).toEqual(['one'])
})

test('a damaged box reads as empty, and is cleared', async () => {
  const windows = fakeWindows()
  windows.local.setItem(`${BOX_KEY}x`, '{not json')
  const box = page(windows.open())
  await settled()
  expect([texts(box), windows.local.map.size]).toEqual([[], 0])
})
