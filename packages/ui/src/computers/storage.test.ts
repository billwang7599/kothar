// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, Upload } from '@kothar/core/shared'
import { fakeWindows } from '../chat/test-windows.ts'
import { computerKey, shownComputer } from '../computer-key.ts'
import { forgetComputer } from './forget.ts'

// Switching computers reloads the same page: fresh modules, the same localStorage and sessionStorage. Home is `main`
// on every computer.

const show = (computer?: string) => history.replaceState(null, '', computer ? `/?computer=${computer}` : '/')
/** A reload on the computer shown. */
async function load() {
  vi.resetModules()
  return {
    drafts: await import('../drafts.ts'),
    outbox: await import('../chat/outbox.ts'),
    pending: await import('../pending-attachments.ts'),
    tabs: await import('../panel-tab.ts'),
    folded: await import('../folded.ts'),
  }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  show()
})

test("This Mac's keys keep their names; a server's carry its id", () => {
  expect(computerKey('kothar.drafts')).toBe('kothar.drafts')
  show('srv1')
  expect(shownComputer()).toBe('srv1')
  expect(computerKey('kothar.drafts')).not.toBe('kothar.drafts')
  expect(computerKey('kothar.drafts')).toContain('srv1')
})

test("showing a server neither shows nor deletes This Mac's drafts, quotes and stash, and back", async () => {
  let m = await load()
  m.drafts.saveDraft('main', 'mac home')
  m.drafts.saveDraft('aaaa1111', 'long unsent text on the Mac')
  m.drafts.saveDraftQuotes('aaaa1111', [{ text: 'quoted on the Mac' }])
  m.drafts.stashDraft('aaaa1111', { text: 'stashed on the Mac', quotes: [] })
  show('srv1')
  m = await load()
  expect(m.drafts.draftOf('main')).toBe('')
  // main.tsx prunes to the server's chats.
  m.drafts.pruneDrafts(['main', 'bbbb2222'])
  m.drafts.saveDraft('main', 'server home')
  show()
  m = await load()
  m.drafts.pruneDrafts(['main', 'aaaa1111'])
  expect(m.drafts.draftOf('main')).toBe('mac home')
  expect(m.drafts.draftOf('aaaa1111')).toBe('long unsent text on the Mac')
  expect(m.drafts.draftQuotesOf('aaaa1111')).toEqual([{ text: 'quoted on the Mac' }])
  expect(m.drafts.stashedCount('aaaa1111')).toBe(1)
  show('srv1')
  m = await load()
  expect(m.drafts.draftOf('main')).toBe('server home')
})

test("a server's prune keeps This Mac's waiting files and space tabs", async () => {
  let m = await load()
  m.pending.setPendingOf('aaaa1111', () => [{ id: 'f1', name: 'a.txt', mimeType: 'text/plain', base64: 'aGk=' } as never])
  m.tabs.chooseSideTab('right', 'memory', 'aaaa1111')
  show('srv1')
  m = await load()
  expect(m.pending.pendingOf('aaaa1111')).toEqual([])
  m.pending.prunePending(['main'])
  m.tabs.pruneSpaceTabs(['main'])
  show()
  m = await load()
  expect(m.pending.pendingOf('aaaa1111').map((p) => p.name)).toEqual(['a.txt'])
  expect(m.tabs.sideTab('right', 'aaaa1111')).toBe('memory')
})

const send = (text: string, attachments?: Upload[]) => ({ type: 'chat.send', chatId: 'main', text, ...(attachments && { attachments }) }) as never
const texts = (sent: ClientMessage[]) => sent.map((m) => m.type === 'chat.send' && m.text)

test('a message held on This Mac is only ever sent to This Mac, and one held on a server only to it', async () => {
  // One window switching between the two, each a page of its own.
  const windows = fakeWindows()
  const page = async (computer?: string) => {
    show(computer)
    return (await load()).outbox.createOutbox(window.load())
  }
  const window = windows.open()
  const flushed = async (box: Awaited<ReturnType<typeof page>>) => {
    const sent: ClientMessage[] = []
    box.flush((msg) => (sent.push(msg), true))
    await vi.waitFor(() => expect(box.waiting()).toBe(false))
    return texts(sent)
  }
  await (await page()).hold(send('for my Mac only'))
  let box = await page('srv1')
  expect(await flushed(box)).toEqual([])
  await box.hold(send('for the server only', [{ name: 'shot.png', mimeType: 'image/png', base64: 'A'.repeat(2_000_000) }]))
  expect([...windows.files.keys()]).toHaveLength(1)
  box = await page()
  expect(await flushed(box)).toEqual(['for my Mac only'])
  // A window of its own on the server, once this one is closed.
  window.close()
  show('srv1')
  const { outbox } = await load()
  expect(await flushed(outbox.createOutbox(windows.open().load()))).toEqual(['for the server only'])
})

test("removing a server forgets only that server's keys and databases", async () => {
  let m = await load()
  m.drafts.saveDraft('main', 'mac home')
  m.folded.foldChat('aaaa1111', true)
  for (const id of ['srv1', 'srv2']) {
    show(id)
    m = await load()
    m.drafts.saveDraft('main', `${id} home`)
    await m.outbox.createOutbox({ local: localStorage, session: sessionStorage }).hold(send(`for ${id}`))
  }
  localStorage.setItem('kothar.theme', 'dark')
  const dropped: string[] = []
  forgetComputer('srv1', [localStorage, sessionStorage], (name) => dropped.push(name))
  expect(dropped).toEqual([computerKey('kothar-outbox', 'srv1'), computerKey('kothar-uploads', 'srv1')])
  expect(Object.keys(localStorage).some((k) => k.includes('srv1'))).toBe(false)
  expect(Object.keys(sessionStorage).some((k) => k.includes('srv1'))).toBe(false)
  expect(localStorage.getItem('kothar.theme')).toBe('dark')
  show('srv2')
  m = await load()
  expect(m.drafts.draftOf('main')).toBe('srv2 home')
  show()
  m = await load()
  expect(m.drafts.draftOf('main')).toBe('mac home')
  expect(localStorage.getItem('kothar.foldedChats')).toContain('aaaa1111')
})
