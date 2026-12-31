// Which of the agents' tabs Kothar closes, when, and which it never does: through the Kothar Chrome extension and
// straight to Chrome, each on a fake Chrome, then the record itself on a fake connection and clock.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatDetail, ExtensionHost, ExtensionTool, ExtensionWait } from '@kothar/extension-api'
import { until as waitUntil } from '@kothar/core/test-wait'
import { createAgent } from './chrome-extension/agent.js'
import { type BrowserExtensionOptions, createBrowserExtension, HAND_OFF_TOOL, SHOW_TOOL } from './index.ts'
import { extensionId } from './relay.ts'
import type { Connection } from './tab-connections.ts'
import { addressToKeep, createTidy, IDLE_MS, LEAVE_SCRIPT, LEFT_MS, LENT_MS, RETRY_MS, UNSEEN, UNSENT_LEFT_MS, UNSENT_MS } from './tab-tidy.ts'
import { fakeChrome, socketWith } from './test-chrome.ts'
import { fakeDevtools } from './test-devtools.ts'

const dirs: string[] = []
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-tidy-')))
  dirs.push(dir)
  return dir
}
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
const until = (check: () => boolean | Promise<boolean>) => waitUntil(check, { tries: 300, everyMs: 10 })
const ORIGIN = `chrome-extension://${extensionId()}`

// The Browser extension on a host with these chats, as the core calls it.
async function browserOn(options: BrowserExtensionOptions, storage = tempDir(), chats = new Map<string, ChatDetail>()) {
  const { extension } = createBrowserExtension({ settleMs: 5, ...options })
  const waits = new Map<string, ExtensionWait>()
  const notified: unknown[] = []
  const host = {
    notify: (n: unknown) => void notified.push(n),
    chat: (id: string) => chats.get(id),
    space: (id: string) => {
      const chat = chats.get(id)
      return chat && { id: chat.parentId ?? chat.id, name: 'Space', folders: [], checkouts: [] }
    },
    wait: (id: string, wait: ExtensionWait) => void waits.set(id, wait),
    endWait: (id: string) => void waits.delete(id),
    storage: { dir: storage },
  } as unknown as ExtensionHost
  const context = { values: {}, host }
  await extension.onStart!(context)
  const stop = () => extension.onStop!(context)
  cleanups.push(stop)
  const chat = (id: string, parentId?: string) => {
    const made = { id, name: id, engine: 'fake', status: 'running', archived: false, keepsContext: true, folders: [], files: [], createdAt: '', ...(parentId && { parentId, worker: true }) } as ChatDetail
    chats.set(id, made)
    return made
  }
  const run = async (id: string, name: string, input: Record<string, unknown>) =>
    String(await (extension.tools!.find((t) => t.name === name) as ExtensionTool).run(input, { caller: chats.get(id)!, ...context } as never))
  const open = (id: string, url: string, newTab = false) => run(id, 'browser_open', { url, newTab })
  const status = (id: string, to: 'idle' | 'running') => extension.onStatusChanged!(chats.get(id)!, to, context)
  // As the core ends a subagent: idle, then gone.
  const remove = (id: string) => {
    const gone = chats.get(id)!
    status(id, 'idle')
    chats.delete(id)
    return extension.onChatRemoved!(gone, context)
  }
  const archive = (id: string) => {
    chats.get(id)!.archived = true
    return extension.onChatArchived!(chats.get(id)!, true, context)
  }
  const answer = (id: string, said: object) => extension.onWaitAction!(chats.get(id)!, said as never, context)
  return { extension, context, waits, notified, chats, chat, run, open, status, remove, archive, answer, stop, storage }
}

// Each way to Chrome, as the tests below use it. tabs: the agents' open tabs' addresses. All of them, by id.
type Chrome = {
  options: BrowserExtensionOptions
  connect: (kothar: Awaited<ReturnType<typeof browserOn>>) => Promise<void>
  ids: () => string[]
  // A page's own window.open or link to a new tab.
  popup: (opener: string) => string
  look: (id: string | undefined) => void
  dragOut: (id: string) => void
  close: (id: string) => void
  // Something for the user's own tabs, which nothing may touch.
  user: string
  allIds: () => string[]
  // How often Chrome came forward.
  forward: () => number
}

const throughExtension = async (): Promise<Chrome> => {
  const fake = fakeChrome()
  fake.answers.set('Page.getFrameTree', { frameTree: { frame: { id: 'F' } } })
  fake.answers.set('Accessibility.getFullAXTree', { nodes: [] })
  const user = fake.addTab({ url: 'https://mail.example', active: true })
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
  cleanups.push(() => agent.unpair())
  const send = fake.chrome.debugger.sendCommand
  fake.chrome.debugger.sendCommand = async (at, method, params) => {
    if (method === 'Page.navigate') fake.tabs.get(at.tabId)!.url = (params as { url: string }).url
    return send(at, method, params)
  }
  const remove = fake.chrome.tabs.remove
  fake.chrome.tabs.remove = async (id) => {
    await remove(id)
    agent.events.onTabRemoved(id)
  }
  return {
    options: { route: 'extension', relay: { port: 0, origin: ORIGIN } },
    async connect({ extension, context }) {
      const view = () => JSON.stringify(extension.settingsView!.render(context))
      await agent.pair(/KOTHAR:\d+:[\w-]+/.exec(view())![0])
      await until(() => view().includes('"Connected"'))
    },
    ids: () => [...fake.tabs.values()].filter((t) => t.groupId !== -1).map((t) => String(t.id)),
    popup(opener) {
      const tab = fake.addTab({ url: 'https://pop.example', groupId: fake.tabs.get(Number(opener))!.groupId, openerTabId: user.id, openedBy: Number(opener) })
      agent.events.onTabCreated(tab)
      return String(tab.id)
    },
    look: (id) => {
      for (const tab of fake.tabs.values()) tab.active = tab.id === (id === undefined ? user.id : Number(id))
    },
    dragOut(id) {
      fake.tabs.get(Number(id))!.groupId = -1
      agent.events.onTabUpdated(Number(id), { groupId: -1 })
    },
    close: (id) => void fake.chrome.tabs.remove(Number(id)),
    user: String(user.id),
    allIds: () => [...fake.tabs.keys()].map(String),
    forward: () => fake.focused.length,
  }
}

const straight = async (): Promise<Chrome> => {
  const home = tempDir()
  const chrome = await fakeDevtools(join(home, 'Chrome'))
  cleanups.push(() => chrome.quit())
  chrome.allowEveryone()
  await chrome.switchOn()
  return {
    options: { route: 'direct', direct: { installs: [chrome.install], open: () => {} } },
    connect: async ({ extension, context }) => {
      void extension.settingsView!.onAction!({ name: 'connect' }, context)
      await until(() => JSON.stringify(extension.settingsView!.render(context)).includes('"Connected"'))
    },
    ids: () => [...chrome.targets.keys()].filter((id) => id !== 'USER' && chrome.targets.get(id)!.windowId !== 1),
    popup: (opener) => chrome.addTarget({ windowId: chrome.targets.get(opener)!.windowId, openerId: opener, url: 'https://pop.example' }).targetId,
    look: (id) => void (chrome.focus.targetId = id),
    dragOut: (id) => chrome.move(id, 1),
    close: (id) => chrome.close(id),
    user: 'USER',
    allIds: () => [...chrome.targets.keys()],
    forward: () => chrome.calls.filter((c) => c.method === 'Target.activateTarget').length,
  }
}

for (const [way, make] of [['through the extension', throughExtension], ['straight to Chrome', straight]] as const) {
  describe(way, () => {
    const setup = async () => {
      const chrome = await make()
      const clock = { at: Date.now() }
      const kothar = await browserOn({ ...chrome.options, now: () => clock.at })
      kothar.chat('sales')
      kothar.chat('sub', 'sales')
      await chrome.connect(kothar)
      // What a chat's call opened: the tabs there weren't before it.
      const opened = async (work: () => Promise<unknown>) => {
        const before = new Set(chrome.ids())
        await work()
        return chrome.ids().filter((id) => !before.has(id))
      }
      return { chrome, kothar, opened, clock }
    }

    it("closes a finished subagent's tabs: its own, the others it opened and the ones its pages did, and no one else's", async () => {
      const { chrome, kothar, opened } = await setup()
      const [lead] = await opened(() => kothar.open('sales', 'https://a.example'))
      const mine = await opened(async () => {
        await kothar.open('sub', 'https://b.example')
        await kothar.open('sub', 'https://c.example', true)
      })
      expect(mine).toHaveLength(2)
      const popup = chrome.popup(mine[0]!)
      await until(async () => (await kothar.run('sub', 'browser_tabs', { action: 'list' })).split('\n').length === 4)
      expect(chrome.ids()).toContain(popup)
      await kothar.remove('sub')
      await until(() => chrome.ids().length === 1)
      expect(chrome.ids()).toEqual([lead])
      expect(chrome.allIds()).toContain(chrome.user)
      expect(chrome.forward()).toBe(0)
    })

    it("a space's turn ending closes its extra tabs and keeps the one it's on, for the next message; archived, that closes too", async () => {
      const { chrome, kothar, opened } = await setup()
      await kothar.open('sales', 'https://a.example')
      const [second] = await opened(() => kothar.open('sales', 'https://b.example', true))
      kothar.status('sales', 'idle')
      await until(() => chrome.ids().length === 1)
      expect(chrome.ids()).toEqual([second])
      kothar.status('sales', 'running')
      expect(await opened(() => kothar.open('sales', 'https://c.example'))).toEqual([])
      kothar.status('sales', 'idle')
      await kothar.archive('sales')
      await until(() => chrome.ids().length === 0)
      expect(chrome.allIds()).toEqual([chrome.user])
      // Used again after: a new tab, and the agent hears why, once.
      kothar.chats.get('sales')!.archived = false
      expect(await kothar.open('sales', 'https://d.example')).toContain('Kothar closed your earlier tab once you were done with it (https://c.example): this is another.')
      expect(await kothar.open('sales', 'https://e.example')).not.toContain('Kothar closed')
    })

    it('closes the tabs a long turn moved off, however many, and says where one was when its chat asks for it', async () => {
      const { chrome, kothar, opened, clock } = await setup()
      const mine = await opened(async () => {
        for (let i = 1; i <= 15; i++) await kothar.open('sales', `https://${i}.example/page?key=secret`, i > 1)
      })
      expect(mine).toHaveLength(15)
      const [subs] = await opened(() => kothar.open('sub', 'https://sub.example'))
      const list = await kothar.run('sales', 'browser_tabs', { action: 'list' })
      const id = /(t\d+): (?:\S+ — )?https:\/\/2\.example/.exec(list)![1]!
      clock.at += LEFT_MS - 1000
      // Back to an older one just before it closes: it stays, and so does the one left for it, for a while.
      const back = /(t\d+): (?:\S+ — )?https:\/\/3\.example/.exec(list)![1]!
      await kothar.run('sales', 'browser_tabs', { action: 'switch', tab: back })
      clock.at += 2000
      await kothar.run('sales', 'browser_tabs', { action: 'switch', tab: back })
      await kothar.open('sub', 'https://sub.example/2')
      await kothar.open('sub', 'https://sub.example/3', true)
      await until(() => chrome.ids().length === 4)
      expect(chrome.ids()).toEqual(expect.arrayContaining([mine[2], mine[14], subs]))
      await expect(kothar.run('sales', 'browser_tabs', { action: 'switch', tab: id })).rejects.toThrow(
        `Kothar closed ${id} once you were done with it (https://2.example/page?key=secret): open the page again with browser_open`,
      )
      expect(readFileSync(join(kothar.storage, 'tabs.json'), 'utf8')).not.toContain('secret')
      expect(chrome.allIds()).toContain(chrome.user)
      expect(chrome.forward()).toBe(0)
    })

    it("a chat's first tab opened with newTab is one tab, not two", async () => {
      const { kothar, opened } = await setup()
      expect(await opened(() => kothar.open('sales', 'https://a.example', true))).toHaveLength(1)
      expect(await opened(() => kothar.open('sales', 'https://b.example', true))).toHaveLength(1)
    })

    it("leaves the tab the user is looking at, and closes it once they aren't", async () => {
      const { chrome, kothar, opened } = await setup()
      const [seen] = await opened(() => kothar.open('sub', 'https://a.example'))
      const [other] = await opened(() => kothar.open('sub', 'https://b.example', true))
      chrome.look(seen)
      await kothar.remove('sub')
      await until(() => !chrome.ids().includes(other!))
      expect(chrome.ids()).toEqual([seen])
      chrome.look(undefined)
      // Any later look at the space's tabs will do.
      await kothar.open('sales', 'https://c.example')
      await kothar.open('sales', 'https://d.example', true)
      kothar.status('sales', 'idle')
      await until(() => !chrome.ids().includes(seen!))
    })

    it('leaves a tab the user dragged out of the group (or window)', async () => {
      const { chrome, kothar, opened } = await setup()
      const [taken] = await opened(() => kothar.open('sub', 'https://a.example'))
      const [other] = await opened(() => kothar.open('sub', 'https://b.example', true))
      chrome.dragOut(taken!)
      await kothar.remove('sub')
      await until(() => !chrome.allIds().includes(other!))
      expect(chrome.allIds()).toContain(taken)
    })

    it('leaves a tab another chat took over', async () => {
      const { chrome, kothar, opened } = await setup()
      const [taken] = await opened(() => kothar.open('sub', 'https://a.example'))
      const [other] = await opened(() => kothar.open('sub', 'https://b.example', true))
      await kothar.run('sales', 'browser_tabs', { action: 'switch', tab: 't1' })
      await kothar.remove('sub')
      await until(() => !chrome.ids().includes(other!))
      expect(chrome.ids()).toEqual([taken])
    })

    it("a tab the user opened from an agent's page isn't picked up by the next agent, nor closed with it", async () => {
      const { chrome, kothar, opened } = await setup()
      const [lead] = await opened(() => kothar.open('sales', 'https://a.example'))
      kothar.status('sales', 'idle')
      const users = chrome.popup(lead!)
      await until(async () => (await kothar.run('sales', 'browser_tabs', { action: 'list' })).includes('pop.example'))
      const mine = await opened(() => kothar.open('sub', 'https://b.example'))
      expect(mine).toHaveLength(1)
      await kothar.remove('sub')
      await until(() => !chrome.ids().includes(mine[0]!))
      expect(chrome.ids()).toEqual([lead, users])
    })

    it('leaves a tab handed to the user, or shown to them, until they click Done', async () => {
      const { chrome, kothar, opened } = await setup()
      for (const tool of [HAND_OFF_TOOL, SHOW_TOOL]) {
        kothar.chat('sub', 'sales')
        const mine = await opened(() => kothar.open('sub', 'https://login.example'))
        const asked = kothar.run('sub', tool, { reason: 'Sign in' })
        await until(() => kothar.waits.has('sub'))
        const extra = chrome.popup(mine[0]!)
        await until(async () => (await kothar.run('sales', 'browser_tabs', { action: 'list' })).split('\n').length >= 2)
        await kothar.answer('sub', { button: 'open' })
        // Stopped with the tab open in front of them, and then they look away: it's still theirs for a while.
        kothar.status('sub', 'idle')
        expect(await asked).toContain('stopped')
        chrome.look(undefined)
        kothar.chat('other', 'sales')
        const [others] = await opened(() => kothar.open('other', 'https://x.example'))
        await kothar.remove('other')
        await until(() => !chrome.ids().includes(others!))
        expect(chrome.ids()).toEqual(expect.arrayContaining([mine[0], extra]))
        // Asked again, and this time Done: then they close with the subagent.
        const again = kothar.run('sub', tool, { reason: 'Sign in' })
        await until(() => kothar.waits.has('sub'))
        await kothar.answer('sub', { button: 'done' })
        expect(await again).toContain('The user is done.')
        await kothar.remove('sub')
        await until(() => chrome.ids().length === 0)
      }
    })

    it('after a restart mid-work, a chat goes on in its tab, and tabs of chats gone since close', async () => {
      const { chrome, kothar, opened } = await setup()
      const [lead] = await opened(() => kothar.open('sales', 'https://a.example'))
      const [sub] = await opened(() => kothar.open('sub', 'https://b.example'))
      await kothar.stop()
      kothar.chats.delete('sub')
      const next = await browserOn(chrome.options, kothar.storage, kothar.chats)
      expect(chrome.ids()).toEqual([lead, sub])
      await chrome.connect(next)
      await until(() => chrome.ids().length === 1)
      expect(await opened(() => next.open('sales', 'https://c.example'))).toEqual([])
      expect(chrome.ids()).toEqual([lead])
    })

    it('a tab closed some other way is forgotten, and a tab opened as its chat ends closes too', async () => {
      const { chrome, kothar, opened } = await setup()
      const [gone] = await opened(() => kothar.open('sub', 'https://a.example'))
      chrome.close(gone!)
      const opening = kothar.open('sub', 'https://b.example', true)
      await kothar.remove('sub')
      await opening.catch(() => {})
      await until(() => chrome.ids().length === 0)
      expect(kothar.notified).toEqual([])
    })
  })
}

describe('through the extension', () => {
  it("with Chrome away, nothing opens it or shows an error; what's due closes when it's back, and nothing else", async () => {
    let launched = 0
    const fake = fakeChrome()
    fake.answers.set('Page.getFrameTree', { frameTree: { frame: { id: 'F' } } })
    fake.answers.set('Accessibility.getFullAXTree', { nodes: [] })
    const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
    cleanups.push(() => agent.unpair())
    const launcher = { find: () => (launched++, undefined), running: () => true, open: async () => true }
    const kothar = await browserOn({ route: 'extension', relay: { port: 0, origin: ORIGIN }, launcher })
    const view = () => JSON.stringify(kothar.extension.settingsView!.render(kothar.context))
    const code = /KOTHAR:\d+:[\w-]+/.exec(view())![0]
    const pair = async () => {
      await agent.pair(code)
      await until(() => view().includes('"Connected"'))
    }
    kothar.chat('sales')
    kothar.chat('sub', 'sales')
    await pair()
    await kothar.open('sales', 'https://a.example')
    await kothar.open('sub', 'https://b.example')
    const [lead, sub] = [...fake.tabs.keys()]
    await agent.unpair()
    await until(() => !view().includes('"Connected"'))
    await kothar.remove('sub')
    expect(JSON.parse(readFileSync(join(kothar.storage, 'tabs.json'), 'utf8')).tabs[`T${sub}`]).toMatchObject({ due: true })
    expect(launched).toBe(0)
    expect(kothar.notified).toEqual([])
    await pair()
    await until(() => !fake.tabs.has(sub!))
    expect([...fake.tabs.keys()]).toEqual([lead])
    expect(launched).toBe(0)
  })

  it("closes a pop-up window's tab once the user isn't in it, and leaves one they moved to a window of their own", async () => {
    const fake = fakeChrome()
    const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
    const { tabId } = await agent.call('create', { space: 'sales', url: 'https://a.example' })
    const popupIn = async (windowId: number) => {
      fake.windows.push({ id: windowId, type: 'popup', incognito: false, focused: true })
      const tab = fake.addTab({ url: 'https://accounts.example', openerTabId: tabId, windowId, active: true })
      agent.events.onTabCreated(tab)
      await until(async () => (await agent.call('tabs', { space: 'sales' })).some((t: { tabId: number }) => t.tabId === tab.id))
      return tab
    }
    const popup = await popupIn(9)
    const row = async () => (await agent.call('tabs', { space: 'sales' })).find((t: { tabId: number }) => t.tabId === popup.id)
    expect(await row()).toMatchObject({ popup: true, front: true })
    fake.windows.find((w) => w.id === 9)!.focused = false
    expect(await row()).toMatchObject({ popup: true, front: false })
    fake.tabs.get(popup.id)!.windowId = 1
    expect(await row()).toBeUndefined()
    await expect(agent.call('close', { space: 'sales', tabId: popup.id })).rejects.toThrow("isn't one of this space's tabs")
  })

  it("keeps its tabs and its one group over its own reload, but takes nothing after Chrome restarts, whose ids may be anyone's", async () => {
    const fake = fakeChrome()
    const newAgent = () => createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
    const agent = newAgent()
    const { tabId } = await agent.call('create', { space: 'sales', url: 'https://a.example' })
    const { tabId: out } = await agent.call('create', { space: 'sales', url: 'https://b.example' })
    for (const id of [tabId, out]) await agent.call('attach', { space: 'sales', tabId: id })
    // The user drags one out while the extension is away.
    fake.tabs.get(out)!.groupId = -1
    fake.reloaded()
    const after = newAgent()
    expect(await after.call('tabs', { space: 'sales' })).toMatchObject([{ tabId }])
    await after.call('create', { space: 'web', url: 'https://c.example' })
    expect(fake.groups.size).toBe(1)
    fake.reloaded({ restarted: true })
    const restarted = newAgent()
    expect(await restarted.call('tabs', { space: 'sales' })).toEqual([])
    await expect(restarted.call('close', { space: 'sales', tabId })).rejects.toThrow("isn't one of this space's tabs")
    expect(fake.tabs.has(tabId)).toBe(true)
  })
})

describe('the record of tabs', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  // A record over a connection that says of each tab what the test does.
  const setup = (file?: string) => {
    const open = new Set<string>()
    const ids = new Map<string, string>()
    const gone = new Map<string, string>()
    // What a tab's page says closing it would lose, how often one was asked, and the tabs with a call on them.
    const holding = new Map<string, 'unsent' | 'loading' | 'hung'>()
    const inUse = new Set<string>()
    const unloaded = new Set<string>()
    let looked = 0
    const seen = new Set<string>()
    const saving = new Map<string, Promise<void>>()
    const evaluated: string[] = []
    const dialogs = new Set<string>()
    let connected = true
    let asked = 0
    const connection = {
      client: {
        closed: false,
        send: async (method: string, { targetId }: { targetId: string }, session?: string) => {
          if (method === UNSEEN) return (asked++, { unseen: !seen.has(targetId), ...(unloaded.has(targetId) && { unloaded: true }) })
          evaluated.push(`${method} ${session}`)
          return {}
        },
      },
      pages: {
        get: (id: string) => (open.has(id) ? { targetId: id, sessionId: `S-${id}`, children: new Map(), ...(dialogs.has(id) && { dialog: {} }) } : undefined),
        close: async (id: string) => void open.delete(id),
        describe: async ({ targetId }: { targetId: string }) => ({ url: `https://${targetId}.example/p?key=secret#top`, title: '' }),
      },
      quiet: { saving: (session: string) => saving.get(session.slice(2)) },
      tabs: new Map(),
      ids,
      closed: gone,
    } as unknown as Connection
    const chats = new Set(['space', 'sub'])
    const tidy = createTidy({ connected: async () => (connected ? connection : undefined), chatIs: (id) => (chats.has(id) ? 'here' : 'gone'), ...(file && { file: () => file }),
      inUse: (id) => inUse.has(id),
      holds: async (_connection, page) => {
        looked++
        const says = holding.get(page.targetId)
        if (says === 'hung') throw new Error('timed out')
        return says
      },
    })
    cleanups.push(() => tidy.stop())
    const claim = (chat: string, id: string) => {
      open.add(id)
      tidy.claim(chat, 'space', id)
    }
    const settle = () => vi.advanceTimersByTimeAsync(0)
    return { tidy, claim, open, seen, saving, evaluated, dialogs, chats, settle, ids, gone, holding, inUse, unloaded, looked: () => looked, connect: (on: boolean) => void (connected = on), asked: () => asked }
  }

  it("closes an idle space's own tab after a long while, says so once, and has no timer while there's nothing to close", async () => {
    const t = setup()
    t.tidy.ended('space', 'turn')
    expect(vi.getTimerCount()).toBe(0)
    t.claim('space', 'A')
    t.tidy.ended('space', 'turn')
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1000)
    expect(t.asked()).toBe(0)
    // Working again, however long, it stays.
    t.tidy.working('space')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * IDLE_MS)
    expect(t.open.has('A')).toBe(true)
    t.tidy.ended('space', 'turn')
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(t.open.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(t.tidy.wasClosed('space')).toBe('https://A.example/p?key=secret#top')
    expect(t.tidy.wasClosed('space')).toBeUndefined()
  })

  it('waits for a download to finish, then closes', async () => {
    const t = setup()
    t.claim('sub', 'A')
    let saved!: () => void
    t.saving.set('A', new Promise((resolve) => (saved = resolve)))
    t.tidy.ended('sub', 'gone')
    await t.settle()
    expect(t.open.has('A')).toBe(true)
    t.saving.delete('A')
    saved()
    await t.settle()
    expect(t.open.size).toBe(0)
  })

  it('looks again at a tab the user is on less and less often, and closes it after', async () => {
    const t = setup()
    t.claim('sub', 'A')
    t.seen.add('A')
    t.tidy.ended('sub', 'gone')
    await t.settle()
    // Never touched while they're on it: its own "Leave site?" stays theirs.
    expect(t.evaluated).toEqual([])
    await vi.advanceTimersByTimeAsync(24 * 60 * RETRY_MS)
    expect(t.asked()).toBeLessThan(35)
    t.seen.clear()
    await vi.advanceTimersByTimeAsync(60 * RETRY_MS)
    expect(t.open.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a tab the user had opened in a hand-off that was stopped for a while, not for good', async () => {
    const t = setup()
    t.claim('sub', 'A')
    t.tidy.lend('sub', 'space')
    t.tidy.shown('sub')
    t.tidy.giveBack('sub', false)
    t.tidy.ended('sub', 'gone')
    await vi.advanceTimersByTimeAsync(LENT_MS - 1000)
    expect(t.open.has('A')).toBe(true)
    await vi.advanceTimersByTimeAsync(2 * LENT_MS)
    expect(t.open.size).toBe(0)
  })

  it("while a chat with no tab of its own shows one of the space's, none of the space's close", async () => {
    const t = setup()
    t.claim('sub', 'A')
    t.tidy.lend('space', 'space')
    t.tidy.ended('sub', 'gone')
    await t.settle()
    expect(t.open.has('A')).toBe(true)
    t.tidy.giveBack('space', true)
    await t.settle()
    expect(t.open.size).toBe(0)
  })

  it("takes the page's say in leaving away before closing it, but not from one a dialog has paused", async () => {
    const t = setup()
    t.claim('sub', 'A')
    t.claim('sub', 'B')
    t.dialogs.add('B')
    t.tidy.ended('sub', 'gone')
    await t.settle()
    expect(t.evaluated).toEqual(['Runtime.evaluate S-A'])
    expect(t.open.size).toBe(0)
  })

  it('a tab its chat went back to, or another took, just before closing stays', async () => {
    const t = setup()
    t.claim('sub', 'A')
    t.claim('sub', 'B')
    t.tidy.ended('sub', 'turn')
    t.tidy.claim('space', 'space', 'A')
    await t.settle()
    expect([...t.open]).toEqual(['A', 'B'])
  })

  it("a tab opened from an agent's page while its chat isn't working, or the user has the page, may be the user's: it's left", async () => {
    const t = setup()
    const openedFrom = (opener: string, id: string) => {
      t.open.add(id)
      t.tidy.adopt(id, opener)
    }
    t.claim('space', 'A')
    t.claim('sub', 'B')
    openedFrom('B', 'agents')
    t.tidy.lend('sub', 'space')
    t.tidy.shown('sub')
    openedFrom('B', 'in-hand-off')
    t.tidy.giveBack('sub', true)
    t.tidy.ended('space', 'turn')
    openedFrom('A', 'after-turn')
    openedFrom('unknown', 'nobodys')
    for (const chat of ['space', 'sub']) t.tidy.ended(chat, 'gone')
    await t.settle()
    expect([...t.open]).toEqual(['in-hand-off', 'after-turn', 'nobodys'])
  })

  const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000)

  it('while a chat works, closes each tab it moved off 5 minutes after, one timer for all, and never the one it is on', async () => {
    const t = setup()
    for (let i = 1; i <= 15; i++) {
      t.claim('space', `T${i}`)
      await minutes(1)
      expect(vi.getTimerCount()).toBeLessThanOrEqual(1)
    }
    // Left 0 to 5 minutes ago: the one it's on, and those it moved off since.
    expect([...t.open]).toEqual(['T11', 'T12', 'T13', 'T14', 'T15'])
    await minutes(24 * 60)
    expect([...t.open]).toEqual(['T15'])
    expect(vi.getTimerCount()).toBe(0)
    // Its next move is on record, not a surprise.
    expect(t.tidy.wasClosed('space')).toBeUndefined()
  })

  it('going back to a tab just before it closes keeps it and starts the other clock; just after, it is gone', async () => {
    const t = setup()
    t.ids.set('B', 't2')
    t.claim('space', 'A')
    t.claim('space', 'B')
    await vi.advanceTimersByTimeAsync(LEFT_MS - 1)
    t.claim('space', 'A')
    await vi.advanceTimersByTimeAsync(LEFT_MS - 1)
    expect([...t.open]).toEqual(['A', 'B'])
    await vi.advanceTimersByTimeAsync(1)
    expect([...t.open]).toEqual(['A'])
    expect([...t.gone]).toEqual([['t2', 'https://B.example/p?key=secret#top']])
  })

  it("keeps two chats' and a subagent's tabs apart, and closes the ones their pages opened too", async () => {
    const t = setup()
    t.chats.add('other')
    t.claim('space', 'A')
    t.claim('other', 'B')
    t.claim('sub', 'C')
    t.claim('sub', 'D')
    t.open.add('popup')
    t.tidy.adopt('popup', 'A')
    await vi.advanceTimersByTimeAsync(LEFT_MS)
    expect([...t.open]).toEqual(['A', 'B', 'D'])
    t.tidy.ended('sub', 'gone')
    await t.settle()
    expect([...t.open]).toEqual(['A', 'B'])
  })

  it('a call on a tab its chat moved off keeps it, and its clock starts as the call ends', async () => {
    const t = setup()
    t.claim('space', 'A')
    t.inUse.add('A')
    t.claim('space', 'B')
    await vi.advanceTimersByTimeAsync(LEFT_MS + RETRY_MS / 2)
    t.inUse.clear()
    t.tidy.used('A')
    await vi.advanceTimersByTimeAsync(LEFT_MS - 1)
    expect(t.open.has('A')).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect([...t.open]).toEqual(['B'])
  })

  it('text typed and not sent keeps a tab longer, not for good, and the page is asked once', async () => {
    const t = setup()
    t.claim('space', 'A')
    t.claim('space', 'B')
    for (const id of ['A', 'B']) t.holding.set(id, 'unsent')
    await vi.advanceTimersByTimeAsync(UNSENT_LEFT_MS - 1)
    expect([...t.open]).toEqual(['A', 'B'])
    expect(t.looked()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect([...t.open]).toEqual(['B'])
    t.tidy.ended('space', 'turn')
    await vi.advanceTimersByTimeAsync(UNSENT_MS - 1)
    expect([...t.open]).toEqual(['B'])
    expect(t.looked()).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.open.size).toBe(0)
  })

  it('used again, a tab kept for its text is asked anew', async () => {
    const t = setup()
    t.claim('space', 'A')
    t.tidy.ended('space', 'turn')
    t.holding.set('A', 'unsent')
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(t.open.has('A')).toBe(true)
    t.tidy.working('space')
    t.holding.clear()
    t.tidy.ended('space', 'turn')
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(t.open.size).toBe(0)
  })

  it('a page still loading, or one that does not answer, is asked again until the longer limit', async () => {
    for (const says of ['loading', 'hung'] as const) {
      const t = setup()
      t.claim('space', 'A')
      t.claim('space', 'B')
      t.holding.set('A', says)
      await vi.advanceTimersByTimeAsync(LEFT_MS)
      expect(t.open.has('A')).toBe(true)
      await vi.advanceTimersByTimeAsync(2 * UNSENT_LEFT_MS)
      expect([...t.open]).toEqual(['B'])
      expect(t.looked()).toBeLessThan(8)
    }
  })

  it("a page Chrome hasn't loaded may hold text: it's kept as one that does, and never loaded to ask", async () => {
    const t = setup()
    t.claim('space', 'A')
    t.tidy.ended('space', 'turn')
    t.unloaded.add('A')
    await vi.advanceTimersByTimeAsync(UNSENT_MS - 1)
    expect(t.open.has('A')).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.open.size).toBe(0)
    expect([t.looked(), t.evaluated]).toEqual([0, []])
  })

  it('during a turn too, a download, the user on it and a hand-off each keep a tab', async () => {
    const t = setup()
    for (const id of ['saving', 'seen', 'on']) t.claim('space', id)
    let saved!: () => void
    t.saving.set('saving', new Promise((resolve) => (saved = resolve)))
    t.seen.add('seen')
    await vi.advanceTimersByTimeAsync(LEFT_MS)
    expect(t.open.size).toBe(3)
    t.saving.clear()
    saved()
    await t.settle()
    expect([...t.open]).toEqual(['seen', 'on'])
    t.tidy.lend('space', 'space')
    t.seen.clear()
    await vi.advanceTimersByTimeAsync(3 * LENT_MS)
    expect(t.open.has('seen')).toBe(true)
    // Done: the agent has a while with what they did there.
    t.tidy.giveBack('space', true)
    await vi.advanceTimersByTimeAsync(LEFT_MS - 1)
    expect(t.open.has('seen')).toBe(true)
    await vi.advanceTimersByTimeAsync(RETRY_MS * 60)
    expect([...t.open]).toEqual(['on'])
  })

  it('with Chrome gone, nothing is tried until it is back', async () => {
    const t = setup()
    t.claim('space', 'A')
    t.claim('space', 'B')
    t.connect(false)
    await vi.advanceTimersByTimeAsync(24 * 60 * RETRY_MS)
    expect([t.open.size, t.asked(), vi.getTimerCount()]).toEqual([2, 0, 0])
    t.connect(true)
    await t.tidy.sweep()
    expect([...t.open]).toEqual(['B'])
  })

  it('Kothar restarting mid-turn goes on where it was: tabs left keep their clock, and the one it was on counts as idle', async () => {
    const file = join(tempDir(), 'tabs.json')
    const t = setup(file)
    t.claim('space', 'A')
    t.claim('space', 'B')
    await vi.advanceTimersByTimeAsync(LEFT_MS - 1000)
    t.tidy.stop()
    const next = setup(file)
    for (const id of ['A', 'B']) next.open.add(id)
    next.tidy.load()
    await vi.advanceTimersByTimeAsync(1000)
    expect([...next.open]).toEqual(['B'])
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(next.open.size).toBe(0)
    next.tidy.stop()
    // Its address stays known, without what may be secret in it.
    expect(readFileSync(file, 'utf8')).not.toMatch(/secret|top/)
    const last = setup(file)
    last.tidy.load()
    expect(last.tidy.wasClosed('space')).toBe('https://b.example/p without its query')
  })

  it("a tab Chrome brought back under a new id is the one it was, found at once or after its space's tabs were", async () => {
    for (const late of [false, true]) {
      const t = setup()
      t.claim('space', 'A')
      t.claim('space', 'B')
      t.tidy.ended('space', 'turn')
      await t.settle()
      t.claim('space', 'B')
      t.tidy.ended('space', 'turn')
      t.open.clear()
      t.open.add('B2')
      if (late) t.tidy.keepOnly('space', (id) => t.open.has(id))
      t.tidy.renamed(['B0', 'B'], 'B2')
      t.tidy.renamed(['unknown'], 'X')
      t.tidy.keepOnly('space', (id) => t.open.has(id))
      expect(t.tidy.current.get('space')).toBe('B2')
      expect(t.tidy.ownerOf('X')).toBeUndefined()
      await vi.advanceTimersByTimeAsync(IDLE_MS)
      expect(t.open.size).toBe(0)
    }
  })

  it('an address goes to disk without its login, query or fragment', () => {
    expect(addressToKeep('https://me:pw@a.example/x?token=1#k')).toBe('https://a.example/x without its query')
    expect(addressToKeep('https://a.example/x')).toBe('https://a.example/x')
    for (const url of ['data:text/html,secret', 'about:blank', 'https://', `https://a.example/${'x'.repeat(600)}`]) expect(addressToKeep(url)).toBe('')
  })

  it('goes on from its file, idle time and all, and starts over from a damaged one', async () => {
    const file = join(tempDir(), 'tabs.json')
    const t = setup(file)
    t.claim('space', 'A')
    t.tidy.ended('space', 'turn')
    await vi.advanceTimersByTimeAsync(IDLE_MS / 2)
    t.tidy.stop()
    const next = setup(file)
    next.open.add('A')
    next.tidy.load()
    expect(next.tidy.current.get('space')).toBe('A')
    await vi.advanceTimersByTimeAsync(IDLE_MS / 2)
    expect(next.open.size).toBe(0)
    writeFileSync(file, '{"tabs":')
    const damaged = setup(file)
    damaged.open.add('A')
    damaged.tidy.load()
    damaged.claim('sub', 'B')
    damaged.tidy.ended('sub', 'gone')
    await damaged.settle()
    expect([...damaged.open]).toEqual(['A'])
    expect(JSON.parse(readFileSync(file, 'utf8')).tabs).toEqual({})
  })
})

it("the script run before closing empties the page, and never fails on one that can't be", () => {
  const did: string[] = []
  runInNewContext(LEAVE_SCRIPT, { document: { open: () => did.push('open'), close: () => did.push('close') } })
  expect(did).toEqual(['open', 'close'])
  const xml = { document: { open: () => { throw new Error('InvalidStateError') } }, onbeforeunload: 'ask' }
  runInNewContext(LEAVE_SCRIPT, xml)
  expect(xml.onbeforeunload).toBeNull()
})
