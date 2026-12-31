// Test helpers for the Kothar Chrome extension (chrome-extension/agent.js): a fake Chrome for it to run on, and the
// WebSocket it opens with its own Origin.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import type { Agent } from './chrome-extension/agent.js'
import { EXTENSION_DIR } from './relay.ts'

// What a loaded page with nothing typed on it answers Kothar's own questions with; its address to anything else.
export const pageSays = (expression: string, { url, title }: { url: string; title: string }): unknown =>
  expression === 'document.readyState' ? 'complete' : expression.startsWith('({ url: location.href') ? { url, title } : url

// A fake Chrome: windows, tabs and tab groups in memory, and a debugger that answers a few calls and records the rest.
// version: the manifest version the extension says it is; this release's by default.
export function fakeChrome({ version }: { version?: string } = {}) {
  type Tab = { id: number; url: string; title: string; groupId: number; windowId: number; active: boolean; openerTabId?: number; pendingUrl?: string; openedBy?: number; index?: number; status?: string }
  // openerTabId: the tab Chrome says opened it. openedBy: the one whose page really did, which only its DevTools target says.
  const tabs = new Map<number, Tab>()
  const groups = new Map<number, { id: number; windowId: number; title?: string; color?: string; collapsed?: boolean }>()
  const attached = new Set<number>()
  const sent: { tabId: number; sessionId?: string; method: string }[] = []
  // What a call answers, by method, when a test says; and the parameters each method was last called with.
  const answers = new Map<string, unknown>()
  const given = new Map<string, object | undefined>()
  const focused: number[] = []
  // The user's windows, the last one used first. Window 1 is a normal one, as when Chrome is open.
  const windows: { id: number; type: string; incognito: boolean; focused?: boolean }[] = [{ id: 1, type: 'normal', incognito: false }]
  const created: { focused?: boolean }[] = []
  // The agent whose events Chrome tells of what happens to tabs and groups (tell), once a test asks.
  let told: Partial<Agent['events']> = {}
  const tell = (events: Partial<Agent['events']>) => void (told = events)
  const groupChanged = (id: number) => told.onGroupUpdated?.({ collapsed: false, ...groups.get(id)! })
  // As Chrome (measured on Chromium 159): a tab coming to the front unfolds its group. Adding a tab to a folded group,
  // or one of its tabs loading or closing behind, doesn't.
  const toFront = (tab: Tab) => {
    for (const other of tabs.values()) if (other.windowId === tab.windowId) other.active = other === tab
    const group = groups.get(tab.groupId)
    const unfolds = group?.collapsed
    if (unfolds) group.collapsed = false
    told.onTabActivated?.({ tabId: tab.id, windowId: tab.windowId })
    if (unfolds) groupChanged(group.id)
  }
  const store: Record<string, Record<string, unknown>> = { session: {}, local: {} }
  let next = 100
  let window = 1
  const area = (name: string) => ({
    get: async (keys: string | string[]) =>
      Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((key) => key in store[name]!).map((key) => [key, store[name]![key]])),
    set: async (values: Record<string, unknown>) => void Object.assign(store[name]!, values),
    remove: async (key: string) => void delete store[name]![key],
  })
  const addTab = (fields: Partial<Tab> = {}) => {
    const tab: Tab = { id: next++, url: 'about:blank', title: '', groupId: -1, windowId: 1, active: false, ...fields }
    tabs.set(tab.id, tab)
    return tab
  }
  const runtime = { reloads: 0 }
  // Each tab's DevTools target id, new for every tab when Chrome restarts (restarted).
  let run = ''
  const targetOf = (tabId: number) => `T${run}${tabId}`
  const manifest = JSON.parse(readFileSync(join(EXTENSION_DIR, 'manifest.json'), 'utf8'))
  const chrome = {
    runtime: {
      getManifest: () => ({ ...manifest, ...(version && { version }) }),
      reload: () => void runtime.reloads++,
    },
    storage: { session: area('session'), local: area('local') },
    tabs: {
      get: async (id: number) => {
        const tab = tabs.get(id)
        if (!tab) throw new Error('No tab with id')
        return { ...tab }
      },
      query: async (q: { groupId?: number; windowId?: number; active?: boolean }) =>
        [...tabs.values()].filter((t) => (q.active === undefined || t.active === q.active) && (q.groupId === undefined || t.groupId === q.groupId) && (q.windowId === undefined || t.windowId === q.windowId)),
      create: async (p: { windowId: number; url: string; active: boolean }) => addTab({ windowId: p.windowId, url: p.url, active: p.active }),
      group: async (p: { groupId?: number; tabIds: number[]; createProperties?: { windowId: number } }) => {
        let id = p.groupId
        if (id === undefined) {
          id = next++
          groups.set(id, { id, windowId: p.createProperties!.windowId, collapsed: false })
          queueMicrotask(() => groupChanged(id!))
        }
        const group = groups.get(id)
        if (!group) throw new Error('No group with id')
        // As Chrome: only a normal window's tabs can be grouped.
        if (p.tabIds.some((tabId) => windows.find((w) => w.id === tabs.get(tabId)?.windowId)?.type === 'popup')) {
          throw new Error('Tabs can only be moved to and from normal windows.')
        }
        // Chrome moves a tab to its new group's window.
        for (const tabId of p.tabIds) Object.assign(tabs.get(tabId)!, { groupId: id, windowId: group.windowId })
        return id
      },
      ungroup: async (ids: number[]) => {
        for (const id of ids) tabs.get(id)!.groupId = -1
      },
      remove: async (id: number) => void tabs.delete(id),
      update: async (id: number, p: { active?: boolean }) => {
        const tab = Object.assign(tabs.get(id)!, p)
        if (p.active) toFront(tab)
        return tab
      },
    },
    tabGroups: {
      get: async (id: number) => {
        const group = groups.get(id)
        if (!group) throw new Error('No group')
        return { ...group }
      },
      // As Chrome: the groups open in any window, one in an incognito window too when the user allows the extension there.
      query: async (q: { title?: string; color?: string }) =>
        [...groups.values()].filter((g) => (q.title === undefined || g.title === q.title) && (q.color === undefined || g.color === q.color)).map((g) => ({ ...g })),
      update: async (id: number, p: object) => {
        const group = Object.assign(groups.get(id)!, p)
        groupChanged(id)
        return group
      },
    },
    windows: {
      create: async (p: { url: string; focused?: boolean }) => {
        const id = ++window
        created.push({ focused: p.focused })
        windows.push({ id, type: 'normal', incognito: false })
        return { id, tabs: [addTab({ windowId: id, url: p.url, active: true })] }
      },
      getLastFocused: async () => {
        if (!windows[0]) throw new Error('No last-focused window')
        return { ...windows[0] }
      },
      getAll: async () => windows.map((w) => ({ ...w })),
      get: async (id: number) => {
        const found = windows.find((w) => w.id === id)
        if (!found) throw new Error(`No window with id: ${id}.`)
        return { ...found }
      },
      update: async (id: number) => void focused.push(id),
    },
    debugger: {
      attach: async ({ tabId }: { tabId: number }) => void attached.add(tabId),
      detach: async ({ tabId }: { tabId: number }) => void attached.delete(tabId),
      getTargets: async () => [...tabs.values()].map((t) => ({ id: targetOf(t.id), tabId: t.id, type: 'page', url: t.url, title: t.title, attached: attached.has(t.id) })),
      sendCommand: async ({ tabId, sessionId }: { tabId: number; sessionId?: string }, method: string, params?: object) => {
        sent.push({ tabId, ...(sessionId && { sessionId }), method })
        given.set(method, params)
        const tab = tabs.get(tabId)!
        if (answers.has(method)) return structuredClone(answers.get(method))
        if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: targetOf(tabId), type: 'page', url: tab.url, title: tab.title, ...(tab.openedBy !== undefined && { openerId: targetOf(tab.openedBy) }) } }
        if (method === 'Runtime.evaluate') return { result: { value: pageSays((params as { expression: string }).expression, tab) } }
        return {}
      },
    },
  }
  // A group as Chrome has it, with its tabs in it: one an older Kothar extension made, say.
  const addGroup = (fields: { title?: string; color?: string; windowId?: number }, tabIds: number[]) => {
    const id = next++
    groups.set(id, { id, windowId: fields.windowId ?? 1, ...(fields.title && { title: fields.title }), color: fields.color ?? 'blue' })
    for (const tabId of tabIds) tabs.get(tabId)!.groupId = id
    return id
  }
  // The user clicks a group's label: it folds or unfolds, and unfolding leaves the tab in front as it was.
  const clickLabel = (id: number) => {
    const group = groups.get(id)!
    group.collapsed = !group.collapsed
    groupChanged(id)
  }
  // A new tab in a group, in front: the user's own ("New tab in group"), which comes with the address it's going to, or
  // one a page in it opened (by), which doesn't. Chrome names the tab that was in front as the opener of either, not the
  // page's (measured on Chromium 159).
  const newTabInGroup = (groupId: number, { by }: { by?: number } = {}) => {
    const { windowId } = groups.get(groupId)!
    const front = [...tabs.values()].find((t) => t.windowId === windowId && t.active)
    const tab = addTab({ windowId, groupId, active: true, ...(front && { openerTabId: front.id }), ...(by === undefined ? { pendingUrl: 'chrome://newtab/' } : { openedBy: by }) })
    told.onTabCreated?.({ ...tab })
    toFront(tab)
    return tab
  }
  // The Kothar extension reloaded: Chrome forgets its session storage, and lets go of its tabs. restarted: Chrome itself
  // did, with the same tabs open again under ids it had given before, and their groups under new ids with the same title
  // and colour (measured on Chromium 159, whose tabs get new ids too).
  const reloaded = ({ restarted = false } = {}) => {
    store.session = {}
    attached.clear()
    if (!restarted) return
    run = 'again-'
    for (const [old, group] of [...groups]) {
      const id = next++
      groups.delete(old)
      groups.set(id, { ...group, id })
      for (const tab of tabs.values()) if (tab.groupId === old) tab.groupId = id
    }
  }
  return { tell, clickLabel, newTabInGroup, reloaded, chrome, tabs, groups, attached, sent, answers, given, focused, addTab, addGroup, windows, created, store, runtime }
}

// The extension's own WebSocket, which Chrome opens with the extension's Origin.
export const socketWith = (origin: string) =>
  class extends WebSocket {
    constructor(url: string) {
      super(url, { origin })
      // A browser's WebSocket reports a refused connection by closing; ws would also throw it.
      this.on('error', () => {})
    }
  }

