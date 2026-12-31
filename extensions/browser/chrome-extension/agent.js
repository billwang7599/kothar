// The Kothar Chrome extension's logic, apart from background.js so tests can run it with a fake `chrome`.
//
// Kothar's core (extensions/browser/relay.ts) connects agents to this over one WebSocket on 127.0.0.1, with the token
// the user pasted from Settings → Browser. Agents act only in tabs inside the one blue "Kothar" tab group,
// and each tab there belongs to the space that opened it: every command names its space, and a tab is driven only while
// it's in the group and that space's. A tab the user drags out of the group is detached and the agents lose it. Tabs are
// driven with chrome.debugger, so Chrome shows its "Kothar started debugging this browser" bar while any tab is
// attached: Kothar has a tab nobody has used for a while let go of (letGo), and the bar goes with the last one.

// 2: one Kothar group for every space, its tabs each a space's (1: a group per space). 3: the watch command.
// (1.6.0 passes on what quiet.ts needs: Fetch.requestPaused, Runtime.bindingCalled, Page.fileChooserOpened.)
export const PROTOCOL = 3
const KEEPALIVE_MS = 20_000
export const GROUP_TITLE = 'Kothar'
// While paired and Kothar isn't there, the extension tries again soon, then less often: a second, doubling to five.
// Each try is local (127.0.0.1) and calls Chrome's storage, which keeps the service worker from being stopped as idle,
// so Chrome connects within seconds of Kothar starting rather than at the next minute's alarm.
// After a few minutes of that, Kothar is likely closed for a while: every half minute, so Chrome's service worker
// can rest (the minute's alarm in background.js wakes it too).
const RETRY_MIN_MS = 1000
const RETRY_MAX_MS = 5000
const RETRY_SLOW_AFTER_MS = 3 * 60_000
const RETRY_SLOW_MS = 30_000
// A try that hasn't opened in this long is given up and another planned. Chrome can leave a socket CONNECTING with no
// connection behind it (seen after Kothar went away and came back); without a limit every later try, the alarm's too,
// sees that socket and does nothing, so Chrome never connects again until the extension is reloaded. A local
// connection opens in milliseconds, so the limit never cuts a real one short.
const CONNECT_TIMEOUT_MS = 10_000
// The alarm that wakes a stopped service worker to try again (background.js): every half minute, since a retry planned
// with a timer is lost when Chrome stops the worker.
export const RECONNECT_ALARM = 'kothar-reconnect'
const ALARM_MINUTES = 0.5
// How Kothar closes a connection whose pairing code it doesn't take (relay.ts WRONG_CODE).
const WRONG_CODE = 4001
// Kothar's native messaging host (relay.ts NATIVE_HOST): Kothar registers it with Chrome, and it answers with the
// pairing code, so the user never pastes one. Without it (an older Kothar, Windows), the popup takes a pasted code.
export const NATIVE_HOST = 'sh.kothar.browser'
// While a code fails, Kothar is asked again at most this often: it may have moved to another port. Each ask starts the
// host (a tiny script), so not on every try.
const ASK_AGAIN_MS = 30_000
// How long after the last change to the group's tabs what's in it is written down (noteLayout), and how long after Chrome
// starts its restored tabs may still turn up (takeBack).
const NOTE_MS = 1000
const TAKE_BACK_MS = 5 * 60_000

// The DevTools events Kothar's browser tools use. Each event of an attached tab is passed on as JSON twice (here, then
// by Kothar to its client), so the rest (a busy page's dataReceived and responseReceived for every request, with full
// headers) stay here, unless an agent's browser_cdp call asked to see them all (the events command).
export const FORWARDED = new Set([
  'Target.attachedToTarget',
  'Target.detachedFromTarget',
  'Target.targetInfoChanged',
  'Page.frameNavigated',
  'Page.frameRequestedNavigation',
  'Page.frameStartedLoading',
  'Page.frameStoppedLoading',
  'Page.domContentEventFired',
  'Page.loadEventFired',
  'Page.navigatedWithinDocument',
  'Page.javascriptDialogOpening',
  'Page.javascriptDialogClosed',
  'Network.requestWillBeSent',
  'Network.loadingFinished',
  'Network.loadingFailed',
  'Inspector.detached',
  'Inspector.targetCrashed',
  // Kothar keeping the tab quiet (quiet.ts): a download taken off its response, the page's own reports, a file picker.
  'Fetch.requestPaused',
  'Runtime.bindingCalled',
  'Page.fileChooserOpened',
])

// Events a tab passes on only once Kothar asks to watch them (the watch command): its console, and what the network
// panel needs beyond FORWARDED, for browser_console and browser_network. Nothing else can be asked for this way.
export const WATCHABLE = new Set([
  'Runtime.consoleAPICalled',
  'Runtime.exceptionThrown',
  'Log.entryAdded',
  'Network.responseReceived',
  'Network.webSocketCreated',
  'Network.webSocketClosed',
])

// Kothar's own reads of a page's tree (Accessibility.getFullAXTree, queryAXTree, getPartialAXTree) carry this
// parameter (snapshot.ts TRIM_PARAM): their answer comes back as trimTree makes it. Any other call, an agent's own
// browser_cdp one included, comes back as Chrome gave it.
export const TRIM_PARAM = 'kotharTrim'

// A tree with only what Kothar reads of each node (snapshot.ts render and AXCache): its id, parent, children, element,
// frame, whether it's ignored, its role, name, description and value, and its properties, each value without its type;
// of where its name came from, only that it's its contents and the elements it points at; and nothing under a text (its
// InlineTextBoxes), which Kothar never reads below. A heavy page's tree comes as about a third of what Chrome gives,
// and a new object per node is quicker to make than deleting from Chrome's (about 10 ms on a 37,000-node page, less
// than the bytes it saves cost to send).
export function trimTree(result) {
  const nodes = result?.nodes
  if (!Array.isArray(nodes)) return result
  const texts = new Set()
  for (const node of nodes) if (node.role?.value === 'StaticText') texts.add(node.nodeId)
  const out = []
  for (const node of nodes) {
    if (node.parentId !== undefined && texts.has(node.parentId)) continue
    const kept = { nodeId: node.nodeId }
    if (node.ignored) kept.ignored = true
    if (node.role) kept.role = { value: node.role.value }
    if (node.name) {
      const name = { value: node.name.value }
      let sources
      for (const source of node.name.sources ?? []) {
        if (source.superseded) continue
        let related
        for (const list of [source.nativeSourceValue?.relatedNodes, source.attributeValue?.relatedNodes]) {
          if (list) for (const r of list) if (r.backendDOMNodeId !== undefined) (related ??= []).push({ backendDOMNodeId: r.backendDOMNodeId })
        }
        const contents = source.type === 'contents' && !!source.value
        if (!contents && !related) continue
        ;(sources ??= []).push({ ...(contents && { type: 'contents', value: true }), ...(related && { nativeSourceValue: { relatedNodes: related } }) })
      }
      if (sources) name.sources = sources
      kept.name = name
    }
    if (node.description) kept.description = { value: node.description.value }
    if (node.value) kept.value = { value: node.value.value }
    if (node.properties?.length) kept.properties = node.properties.map((p) => ({ name: p.name, value: { value: p.value?.value } }))
    if (node.childIds?.length && !texts.has(node.nodeId)) kept.childIds = node.childIds
    if (node.parentId !== undefined) kept.parentId = node.parentId
    if (node.backendDOMNodeId !== undefined) kept.backendDOMNodeId = node.backendDOMNodeId
    if (node.frameId !== undefined) kept.frameId = node.frameId
    out.push(kept)
  }
  return { ...result, nodes: out }
}

// "KOTHAR:<port>:<token>", as Settings shows it.
export function parseCode(code) {
  const match = /^KOTHAR:(\d{1,5}):([A-Za-z0-9_-]{16,})$/.exec(String(code ?? '').trim())
  if (!match) return undefined
  const port = Number(match[1])
  return port > 0 && port < 65536 ? { port, token: match[2] } : undefined
}

// chrome.debugger rejects with the DevTools error as JSON text; Kothar's client wants its message.
export function errorText(error) {
  const text = String(error?.message ?? error)
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed?.message === 'string') return parsed.message
  } catch {}
  return text
}

// Makes the reconnect alarm unless it's there already at its period. background.js runs this on every wake: creating it
// each time would push it a full period away again, and an older copy's minute alarm is made anew at the half minute.
export async function keepAlarm(chrome) {
  const alarm = await chrome.alarms.get(RECONNECT_ALARM).catch(() => undefined)
  if (alarm?.periodInMinutes === ALARM_MINUTES) return
  await chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: ALARM_MINUTES })
}

// An address as it's written down to know a tab by after Chrome restarts: a salted hash, and never of its query or
// fragment, so nothing the user or an agent visited can be read back from Chrome's storage.
async function addressHash(salt, url) {
  let bare = url
  try {
    const { protocol, host, pathname } = new URL(url)
    bare = `${protocol}//${host}${pathname}`
  } catch {}
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt} ${bare}`))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function createAgent({ chrome, WebSocket, setTimer = setTimeout, now = Date.now }) {
  // The one Kothar group (its id, kept for the browser session: group ids change on restart) and which space each tab
  // in it belongs to (tabId → spaceId), saved with it as owners so a restarted service worker still knows; and the tabs
  // attached to the debugger.
  let group
  const members = new Map()
  // Members that are a pop-up window's tab (a "Sign in with Google" window an agent's page opened): Chrome can't put a
  // pop-up window's tab in a group, so these stay the space's outside it, until the window closes.
  const popups = new Set()
  const attached = new Set()
  // Each tab's DevTools target id, once it's been attached: Chrome never gives one twice, unlike tab and group ids.
  const targets = new Map()
  // The target ids a tab Chrome brought back had before (takeBack), so Kothar knows it as the one it was.
  const was = new Map()
  // The group as it was when Chrome was last closed, until its tabs are found again; and a look for them going on.
  let before
  let taking
  let noting = false
  // Tabs whose every event goes to Kothar for now, by how many calls asked.
  const allEvents = new Map()
  // The WATCHABLE events each tab passes on besides FORWARDED, once asked, until it's detached.
  const watched = new Map()
  let socket
  let status = 'unpaired'
  let keepalive
  let retryMs = RETRY_MIN_MS
  // Since when Kothar hasn't been reachable, while it isn't.
  let failingSince
  let loaded
  // The tab in front in each window (windowId → tabId), so one a page opens in front of the user can go behind again
  // (stayBehind); and the tabs a page just opened so, until Chrome says they came to the front.
  const fronts = new Map()
  const pushy = new Set()
  // A create in progress: Chrome tells of its tab joining the group before the create knows the group's id.
  let creating = Promise.resolve()
  // A connect in progress: a waking service worker connects from its first line and from the event that woke it (the
  // minute's alarm, Chrome starting) at once; both share one try, so one socket and at most one ask of Kothar's host.
  let connecting

  // Kept twice: Chrome clears storage.session when this extension reloads (each time Kothar updates it), with its tabs
  // still open, so they're also kept on disk (recover).
  const save = async () => {
    const kept = { group, owners: Object.fromEntries(members), popups: [...popups], targets: Object.fromEntries(targets), was: Object.fromEntries(was) }
    await chrome.storage.session.set({ ...kept, before })
    await chrome.storage.local.set({ kept }).catch(() => {})
  }

  // After a reload, the tabs that were Kothar's still are, and so is their group: only those still where they were with
  // the same target id. After Chrome itself restarted none has it (its ids may be anyone's tab now): takeBack finds those
  // it can be sure of, and the rest are left to the user.
  async function recover() {
    const { kept, layout } = await chrome.storage.local.get(['kept', 'layout'])
    const live = new Map((await chrome.debugger.getTargets()).map((t) => [t.id, t.tabId]))
    const windowTabs = new Set(kept?.popups)
    for (const [id, target] of Object.entries((kept?.group !== undefined && kept.targets) || {})) {
      const tabId = Number(id)
      const space = kept.owners?.[id]
      const tab = space !== undefined && live.get(target) === tabId && (await chrome.tabs.get(tabId).catch(() => undefined))
      if (!tab || (tab.groupId !== kept.group && !windowTabs.has(tabId))) continue
      members.set(tabId, space)
      targets.set(tabId, target)
      if (windowTabs.has(tabId)) popups.add(tabId)
      if (kept.was?.[id]) was.set(tabId, kept.was[id])
      if (tab.groupId === kept.group) group = kept.group
    }
    // Only a pop-up window was left, with no group: it's the user's.
    if (group === undefined) {
      for (const kept of [members, targets, popups, was]) kept.clear()
      if (layout?.tabs?.some((t) => t.space !== undefined)) before = { ...layout, until: now() + TAKE_BACK_MS }
    }
    await save()
  }

  const inOrder = (tabs) => [...tabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
  const addressOf = (tab) => tab.url || tab.pendingUrl || ''

  // Writes down what's in the group, in order: each tab's address (addressHash), and for an agent's its space and target
  // ids. Once after a burst of changes, and only if it's not what's written already.
  function noteLayout() {
    if (noting) return
    noting = true
    setTimer(() => {
      noting = false
      void writeLayout().catch(() => {})
    }, NOTE_MS)
  }
  async function writeLayout() {
    await load()
    // Until the tabs Chrome brings back are found, what's written is all there is to know them by.
    await takeBack()
    if (before) return
    const { layout } = await chrome.storage.local.get('layout')
    const salt = layout?.salt ?? crypto.randomUUID()
    const tabs = group === undefined ? [] : inOrder(await chrome.tabs.query({ groupId: group }).catch(() => []))
    const next = {
      salt,
      tabs: await Promise.all(
        tabs.map(async (tab) => {
          const target = targets.get(tab.id)
          const mine = members.has(tab.id) && target !== undefined
          return { address: await addressHash(salt, addressOf(tab)), ...(mine && { space: members.get(tab.id), targets: [...(was.get(tab.id) ?? []), target].slice(-5) }) }
        }),
      ),
    }
    if (JSON.stringify(next) !== JSON.stringify(layout)) await chrome.storage.local.set({ layout: next })
  }

  // After Chrome restarted, the group it restored has new ids, and so do its tabs. They're the agents' again only when
  // exactly one Kothar group holds the very tabs written down, all of them in the same order: then each is the one that
  // was there, the user's own among them too, which stay theirs. Anything else (a tab moved, closed or gone elsewhere, a
  // second group like it) leaves them all to the user.
  function takeBack() {
    if (!before) return Promise.resolve()
    return (taking ??= findBack()
      .catch(() => {})
      .finally(() => (taking = undefined)))
  }
  async function findBack() {
    if (now() > before.until) {
      before = undefined
      return save()
    }
    const found = []
    for (const g of await leftGroups()) {
      // Those opened since Chrome started aren't among them.
      const tabs = inOrder(await chrome.tabs.query({ groupId: g.id })).filter((t) => !members.has(t.id))
      if (tabs.length !== before.tabs.length) continue
      const addresses = await Promise.all(tabs.map((t) => addressHash(before.salt, addressOf(t))))
      if (addresses.every((address, i) => address === before.tabs[i].address)) found.push({ id: g.id, tabs })
    }
    if (found.length !== 1 || (group !== undefined && group !== found[0].id)) return
    const live = new Map((await chrome.debugger.getTargets()).map((t) => [t.tabId, t]))
    const back = []
    for (const [i, tab] of found[0].tabs.entries()) {
      const { space, targets: had } = before.tabs[i]
      const target = live.get(tab.id)
      if (space === undefined || !target) continue
      members.set(tab.id, space)
      targets.set(tab.id, target.id)
      was.set(tab.id, had)
      back.push({ space, tabId: tab.id, was: had, targetInfo: infoOf(target) })
    }
    group = found[0].id
    before = undefined
    await save()
    noteLayout()
    for (const tab of back) emit('tabAdded', tab)
  }

  // Before this version each space had a group of its own ("Kothar · <space>", saved as groups: spaceId → groupId).
  // Their tabs move into the one group, keeping their spaces; a tab that can't move leaves Kothar's hands as a plain
  // tab of the user's. Nothing else in the user's Chrome is touched.
  async function mergeOldGroups(old) {
    for (const [space, groupId] of Object.entries(old)) {
      const tabs = await chrome.tabs.query({ groupId }).catch(() => [])
      if (!tabs.length) continue
      if (group === undefined) {
        group = groupId
        await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: 'blue' }).catch(() => {})
      } else {
        const ids = tabs.map((t) => t.id)
        const moved = await chrome.tabs.group({ groupId: group, tabIds: ids }).then(() => true, () => false)
        if (!moved) {
          await chrome.tabs.ungroup(ids).catch(() => {})
          continue
        }
      }
      for (const tab of tabs) members.set(tab.id, space)
    }
    await chrome.storage.session.remove('groups').catch(() => {})
    await save()
  }

  const load = () =>
    (loaded ??= chrome.storage.session.get(['group', 'owners', 'groups', 'popups', 'targets', 'was', 'before']).then(async (saved) => {
      for (const tab of await chrome.tabs.query({ active: true }).catch(() => [])) if (!fronts.has(tab.windowId)) fronts.set(tab.windowId, tab.id)
      group = saved.group
      for (const [tabId, space] of Object.entries(saved.owners ?? {})) members.set(Number(tabId), space)
      for (const tabId of saved.popups ?? []) if (members.has(tabId)) popups.add(tabId)
      for (const [tabId, target] of Object.entries(saved.targets ?? {})) if (members.has(Number(tabId))) targets.set(Number(tabId), target)
      for (const [tabId, had] of Object.entries(saved.was ?? {})) if (members.has(Number(tabId))) was.set(Number(tabId), had)
      before = saved.before
      if (saved.groups && Object.keys(saved.groups).length) await mergeOldGroups(saved.groups)
      else if (!('owners' in saved)) await recover().catch(() => {})
      // Just started, this has nothing attached: what Chrome still holds for it is from before the service worker was
      // stopped, and nobody would let go of it.
      await Promise.all([...members.keys()].map((tabId) => chrome.debugger.detach({ tabId }).catch(() => {})))
      if (group !== undefined || before) noteLayout()
    }))

  const emit = (method, params) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify({ method, params }))
  }

  // The Kothar group, if it still exists.
  async function theGroup() {
    await load()
    if (group === undefined) return undefined
    try {
      return await chrome.tabGroups.get(group)
    } catch {
      group = undefined
      // Its tabs aren't Kothar's any more: the debugger lets go of them, as when a tab leaves (Chrome's bar goes, and
      // their pages stop sending DevTools events this way).
      for (const tabId of attached) chrome.debugger.detach({ tabId }).catch(() => {})
      attached.clear()
      allEvents.clear()
      watched.clear()
      members.clear()
      targets.clear()
      popups.clear()
      was.clear()
      await save()
      return undefined
    }
  }

  // Whether a member tab is still where Kothar keeps its tabs: in the group, or a pop-up window's tab.
  const inPlace = (tab, groupId) => tab.groupId === groupId || popups.has(tab.id)

  // The tab, if it's in the Kothar group (or a pop-up window it opened) and belongs to this space; otherwise an error
  // the agent sees.
  async function tabIn(space, tabId) {
    const found = await theGroup()
    const tab = found && members.get(tabId) === space && (await chrome.tabs.get(tabId).catch(() => undefined))
    if (!tab || !inPlace(tab, found.id)) throw new Error(`Tab ${tabId} isn't one of this space's tabs in the Kothar tab group`)
    return tab
  }

  const infoOf = (target) => ({ targetId: target.id, type: target.type, url: target.url, title: target.title })

  // What attaching would say of a tab, without attaching; undefined when Chrome doesn't list it.
  async function known(tabId) {
    const target = (await chrome.debugger.getTargets().catch(() => [])).find((t) => t.tabId === tabId)
    if (!target || !members.has(tabId)) return undefined
    targets.set(tabId, target.id)
    await save()
    return infoOf(target)
  }

  // The tab whose page opened this one, as the new tab's own DevTools target names it, for a noopener link too. Chrome's
  // openerTabId can't tell: for a tab opened from behind it's the one in front, the user's or another space's (measured
  // on Chromium 159). Undefined when it can't be known. The tab is let go of again: it may turn out not to be an agent's.
  async function pageBehind(tabId) {
    try {
      await chrome.debugger.attach({ tabId }, '1.3')
    } catch {
      return undefined
    }
    try {
      const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, 'Target.getTargetInfo')
      if (!targetInfo.openerId) return undefined
      return (await chrome.debugger.getTargets()).find((t) => t.id === targetInfo.openerId)?.tabId
    } catch {
      return undefined
    } finally {
      await chrome.debugger.detach({ tabId }).catch(() => {})
    }
  }

  function leave(tabId) {
    const space = members.get(tabId)
    if (space === undefined) return
    members.delete(tabId)
    targets.delete(tabId)
    popups.delete(tabId)
    was.delete(tabId)
    allEvents.delete(tabId)
    watched.delete(tabId)
    void save()
    if (attached.delete(tabId)) chrome.debugger.detach({ tabId }).catch(() => {})
    emit('tabRemoved', { space, tabId })
  }

  // The space's tabs in the Kothar group, in the order Chrome shows them, then its pop-up windows' tabs. One the user moved
  // out of its pop-up window is theirs.
  async function tabsOf(space) {
    const found = await theGroup()
    if (!found) return []
    const tabs = await chrome.tabs.query({ groupId: found.id })
    const ids = [...popups].filter((id) => members.get(id) === space)
    const windows = []
    for (const id of ids) {
      const tab = await chrome.tabs.get(id).catch(() => undefined)
      const window = tab && (await chrome.windows.get(tab.windowId).catch(() => undefined))
      if (window?.type === 'popup') windows.push({ ...tab, front: !!window.focused })
      else if (window) leave(id)
    }
    return [...tabs.filter((t) => members.get(t.id) === space), ...windows]
  }

  // Whether the group may be in this window: never an incognito one (whose tabs aren't the user's logins) nor a popup or
  // app window.
  const fits = (w) => w && w.type === 'normal' && !w.incognito

  // The user's window for the group: the normal one they last used, else any normal one. Undefined when none is open.
  async function usersWindow() {
    const last = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined)
    if (fits(last)) return last.id
    const all = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => [])
    return all.find(fits)?.id
  }

  // The Kothar groups open in the user's normal windows.
  async function leftGroups() {
    const groups = await chrome.tabGroups.query({ title: GROUP_TITLE, color: 'blue' }).catch(() => [])
    if (!groups.length) return []
    const windows = new Set((await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => [])).filter(fits).map((w) => w.id))
    return groups.filter((g) => windows.has(g.windowId))
  }

  // A Kothar group already in Chrome while this knows of none: one Chrome restored when it restarted, under a new id. The
  // one in the user's window, if there are several. Only the group is Kothar's to use: the tabs in it stay the user's,
  // but for those takeBack is sure of.
  async function leftGroup() {
    const open = await leftGroups()
    if (open.length < 2) return open[0]
    const windowId = await usersWindow()
    return open.find((g) => g.windowId === windowId) ?? open[0]
  }

  // Whether the user keeps the group folded: as they last left it (onGroupUpdated), folded until they've said.
  const keptFolded = async () => (await chrome.storage.local.get('folded')).folded !== false

  // A page's link or window.open puts its new tab in front of the user, and Chrome unfolds the group for it. While they
  // keep the group folded, the tab they were on (from) comes back and the group folds again. Not when that was one of
  // the group's own, where they may have clicked the link themselves, nor once they've gone to another tab.
  async function stayBehind(opened, from) {
    const [tab, back] = await Promise.all([opened.id, from].map((id) => chrome.tabs.get(id).catch(() => undefined)))
    if (!tab?.active) return
    if (!back || back.windowId !== tab.windowId || back.groupId === group || !(await keptFolded())) return void fronts.set(tab.windowId, tab.id)
    await chrome.tabs.update(from, { active: true })
    await chrome.tabGroups.update(group, { collapsed: true })
  }

  // A new tab for the space in the group Chrome restored, which becomes the one Kothar group. Without one, or when it goes
  // (with its window, even) before the tab is in it, group stays undefined; the tab is returned if it was opened.
  async function openInLeftGroup(space, url) {
    const left = await leftGroup()
    const tab = left && (await chrome.tabs.create({ windowId: left.windowId, url, active: false }).catch(() => undefined))
    if (!tab) return undefined
    members.set(tab.id, space)
    group = await chrome.tabs.group({ groupId: left.id, tabIds: [tab.id] }).catch(() => undefined)
    return tab
  }

  // A new background tab in the user's window. With no window open, one opens unfocused.
  async function openInUsersWindow(url) {
    const windowId = await usersWindow()
    if (windowId !== undefined) return await chrome.tabs.create({ windowId, url, active: false })
    const window = await chrome.windows.create({ url, focused: false })
    return window.tabs[0]
  }

  // A new tab for the space, in the one Kothar group. The group is one Chrome restored, or starts in the window the user last used, as a background
  // tab: no window opens, nothing takes focus and the user's own tab stays in front. With no window open, one opens
  // unfocused. Later tabs open wherever the group is now, always in the background: even in a window of only Kothar's
  // tabs, the user may be looking at one of them.
  async function createTab({ space, url }) {
    await load()
    await takeBack()
    const target = url || 'about:blank'
    const found = await theGroup()
    let tab
    if (!found) {
      tab = await openInLeftGroup(space, target)
      if (group === undefined) {
        tab ??= await openInUsersWindow(target)
        members.set(tab.id, space)
        // Never folded around the tab in front: the only one of a window opened for it.
        const collapsed = !tab.active && (await keptFolded())
        group = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } })
        await chrome.tabGroups.update(group, { title: GROUP_TITLE, color: 'blue', collapsed })
      }
    } else {
      tab = await chrome.tabs.create({ windowId: found.windowId, url: target, active: false })
      members.set(tab.id, space)
      await chrome.tabs.group({ groupId: found.id, tabIds: [tab.id] })
    }
    await save()
    noteLayout()
    return { tabId: tab.id }
  }

  const commands = {
    // Adds WATCHABLE events to what this tab passes on, while it stays attached.
    async watch({ space, tabId, methods }) {
      await tabIn(space, tabId)
      const set = watched.get(tabId) ?? new Set()
      for (const method of Array.isArray(methods) ? methods : []) if (WATCHABLE.has(method)) set.add(method)
      watched.set(tabId, set)
      return {}
    },

    // was, targetInfo: one Chrome brought back when it restarted, so Kothar knows it without attaching to it. unloaded:
    // Chrome hasn't loaded its page yet.
    async tabs({ space }) {
      await load()
      await takeBack()
      const tabs = await tabsOf(space)
      const back = tabs.some((t) => was.has(t.id)) ? new Map((await chrome.debugger.getTargets().catch(() => [])).map((t) => [t.tabId, t])) : undefined
      const again = (id) => was.has(id) && back.has(id) && { was: was.get(id), targetInfo: infoOf(back.get(id)) }
      return tabs.map((t) => ({ ...again(t.id), ...(t.status === 'unloaded' && { unloaded: true }), tabId: t.id, url: t.url ?? t.pendingUrl ?? '', title: t.title ?? '', active: !!t.active, ...(popups.has(t.id) && { popup: true, front: t.front }) }))
    },

    async attach({ space, tabId }) {
      await tabIn(space, tabId)
      if (!attached.has(tabId)) {
        try {
          await chrome.debugger.attach({ tabId }, '1.3')
        } catch (error) {
          // Left attached by this extension before a restart of its service worker: start over.
          if (!/already attached/i.test(String(error?.message ?? error))) throw error
          await chrome.debugger.detach({ tabId }).catch(() => {})
          await chrome.debugger.attach({ tabId }, '1.3')
        }
        attached.add(tabId)
      }
      const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, 'Target.getTargetInfo')
      if (members.has(tabId) && targets.get(tabId) !== targetInfo.targetId) {
        targets.set(tabId, targetInfo.targetId)
        await save()
        noteLayout()
      }
      return { targetInfo }
    },

    // Nobody has used the tab for a while: the debugger lets go of it, and nothing else changes. It's still the space's,
    // where it is, until the next attach. Not told as detached: that's the user's Cancel, or the tab going.
    async letGo({ space, tabId }) {
      await tabIn(space, tabId)
      allEvents.delete(tabId)
      watched.delete(tabId)
      if (attached.delete(tabId)) await chrome.debugger.detach({ tabId }).catch(() => {})
      return {}
    },

    async send({ space, tabId, sessionId, method, params }) {
      if (members.get(tabId) !== space || !attached.has(tabId)) await tabIn(space, tabId)
      if (!attached.has(tabId)) throw new Error(`Tab ${tabId} isn't attached`)
      const { [TRIM_PARAM]: trim, ...rest } = params ?? {}
      const result = await chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, rest)
      return trim === true && method.startsWith('Accessibility.') ? trimTree(result) : result
    },

    // One at a time, so two spaces' first tabs never make two groups.
    create(params) {
      const made = creating.then(() => createTab(params))
      creating = made.catch(() => {})
      return made
    },

    async close({ space, tabId }) {
      await tabIn(space, tabId)
      await chrome.tabs.remove(tabId)
      return {}
    },

    // Brings the space's tab in front of the user: the group's window focused, the group open, the given tab (or the
    // space's active one, or its first) showing. Not focused when the space has no tab.
    async focus({ space, tabId }) {
      const tabs = await tabsOf(space)
      const pick = tabs.find((t) => t.id === tabId) ?? tabs.find((t) => t.active) ?? tabs[0]
      if (!pick) return { focused: false }
      // The tab first: a group that unfolds with its tab in front isn't the user's own unfolding (onGroupUpdated).
      await chrome.tabs.update(pick.id, { active: true })
      if (!popups.has(pick.id)) await chrome.tabGroups.update(pick.groupId, { collapsed: false })
      await chrome.windows.update(pick.windowId, { focused: true })
      return { focused: true }
    },

    // Kothar shipped a newer copy of this extension into its folder: Chrome loads it on a reload. After this answer,
    // so Kothar hears it was done; the connection then drops and the new copy connects.
    async reload() {
      setTimer(() => chrome.runtime.reload(), 50)
      return {}
    },

    // Every event of the tab while on (an agent's browser_cdp call that wants to see them), else only FORWARDED.
    async events({ space, tabId, all }) {
      await tabIn(space, tabId)
      const count = (allEvents.get(tabId) ?? 0) + (all ? 1 : -1)
      if (count > 0) allEvents.set(tabId, count)
      else allEvents.delete(tabId)
      return {}
    },
  }

  // One command from Kothar, by name; anything else is refused.
  async function call(method, params) {
    const run = Object.hasOwn(commands, method) ? commands[method] : undefined
    if (!run) throw new Error(`Unknown command ${method}`)
    if (typeof params?.space !== 'string' || !params.space) throw new Error('No space given')
    return await run(params)
  }

  async function onMessage(data) {
    let message
    try {
      message = JSON.parse(String(data))
    } catch {
      return
    }
    if (message.id === undefined) return
    try {
      const result = await call(message.method, message.params)
      socket?.send(JSON.stringify({ id: message.id, result: result ?? {} }))
    } catch (error) {
      socket?.send(JSON.stringify({ id: message.id, error: { message: errorText(error) } }))
    }
  }

  // The pairing code from Kothar itself, through its native messaging host; undefined when Kothar hasn't registered one.
  let askedAt = -Infinity
  async function fromKothar() {
    if (typeof chrome.runtime?.sendNativeMessage !== 'function') return undefined
    askedAt = now()
    try {
      const reply = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'pairing' })
      const pairing = parseCode(reply?.code)
      if (pairing) await chrome.storage.local.set({ pairing })
      return pairing
    } catch {
      return undefined
    }
  }

  // A try ends when its socket is made, or after CONNECT_TIMEOUT_MS when reading the code (Chrome's storage, Kothar's
  // host) never answers, so one stuck try can't keep every later one waiting on it.
  function connect() {
    if (connecting) return connecting
    const tried = Promise.race([open(), new Promise((resolve) => setTimer(resolve, CONNECT_TIMEOUT_MS))])
    const mine = tried.finally(() => {
      if (connecting === mine) connecting = undefined
    })
    return (connecting = mine)
  }

  async function open() {
    if (socket && socket.readyState <= 1) return
    let { pairing, unpaired } = await chrome.storage.local.get(['pairing', 'unpaired'])
    // Unpaired from the popup, it stays so until a code is pasted.
    if (!unpaired) pairing ??= await fromKothar()
    if (!pairing) return void (status = 'unpaired')
    // A try that outlived its time may end after a later one made its socket.
    if (socket && socket.readyState <= 1) return
    status = 'connecting'
    const ws = new WebSocket(`ws://127.0.0.1:${pairing.port}/extension?token=${encodeURIComponent(pairing.token)}`)
    socket = ws
    setTimer(() => {
      if (socket !== ws || ws.readyState !== 0) return
      socket = undefined
      ws.onclose = null
      try {
        ws.close()
      } catch {}
      lost()
    }, CONNECT_TIMEOUT_MS)
    ws.onopen = () => {
      status = 'connected'
      retryMs = RETRY_MIN_MS
      failingSince = undefined
      // Its version, so Kothar can tell when Chrome still runs an older copy than the one Kothar ships (Chrome loads an
      // unpacked extension's new files only when it's reloaded), and that it can reload itself when asked.
      const version = chrome.runtime?.getManifest?.().version
      ws.send(JSON.stringify({ method: 'hello', params: { protocol: PROTOCOL, ...(version && { version }), reload: true } }))
      clearInterval(keepalive)
      // Traffic keeps the service worker alive while Kothar is connected.
      keepalive = setInterval(() => emit('ping', {}), KEEPALIVE_MS)
    }
    ws.onmessage = (event) => void onMessage(event.data)
    ws.onclose = (event) => {
      if (socket !== ws) return
      socket = undefined
      lost(event)
    }
  }

  // The socket closed, or its try was given up: what it held goes, and the next try is planned.
  function lost(event) {
    clearInterval(keepalive)
    // The debugger stays only while Kothar is there to use it.
    for (const tabId of attached) chrome.debugger.detach({ tabId }).catch(() => {})
    attached.clear()
    watched.clear()
    // A browser_cdp call that turned every event on is gone with the connection, so its off never comes.
    allEvents.clear()
    // Kothar refused this code (the user made a new one): Kothar is asked for the new one, which the next try uses;
    // without an answer it keeps trying the old one in case it's put back, saying so.
    if (event?.code === WRONG_CODE) status = 'wrongCode'
    else status = status === 'connected' || status === 'connecting' ? 'offline' : status
    failingSince ??= now()
    // A refused code, or a port nothing answers on for a while (Kothar moved, or isn't running): Kothar may have a new
    // code. Not while the user unpaired: then only a pasted code pairs it.
    const ask = event?.code === WRONG_CODE || now() - askedAt >= ASK_AGAIN_MS
    if (ask) void chrome.storage.local.get('unpaired').then(({ unpaired }) => (unpaired ? undefined : fromKothar()))
    if (now() - failingSince >= RETRY_SLOW_AFTER_MS) retryMs = RETRY_SLOW_MS
    setTimer(() => void connect(), retryMs)
    retryMs = Math.min(retryMs * 2, Math.max(retryMs, RETRY_MAX_MS))
  }

  function disconnect() {
    const ws = socket
    socket = undefined
    clearInterval(keepalive)
    for (const tabId of attached) chrome.debugger.detach({ tabId }).catch(() => {})
    attached.clear()
    watched.clear()
    allEvents.clear()
    ws?.close()
  }

  // Chrome's events, wired by background.js.
  const events = {
    // A popup or link opened from a space's tab is that space's too, in the Kothar group. A pop-up window (a sign-in)
    // can't join a group: it stays the space's beside it, so the agent still sees where the sign-in went. One the user
    // opens (Cmd+click, "New tab in group", a closed tab reopened) is theirs, from a space's tab too: it comes with the
    // address it's going to, which one a page opens never does (measured on Chromium 159).
    onTabCreated(tab) {
      if (tab.pendingUrl) return
      // Opened in front, in the group. Which tab they were on is read now, before Chrome says the new one is in front.
      const from = tab.active && group !== undefined && tab.groupId === group ? fronts.get(tab.windowId) : undefined
      if (from !== undefined) pushy.add(tab.id)
      void load().then(async () => {
        if (from !== undefined) await stayBehind(tab, from).catch(() => {})
        // Not one Kothar is opening itself: letting go of it after asking would undo its attach.
        await creating
        if (members.has(tab.id)) return
        // Chrome's word is right for a pop-up window, and when no agent's page is at work: then the user is in the tab.
        const opener = tab.groupId === group && attached.size ? await pageBehind(tab.id) : tab.openerTabId
        const space = opener === undefined ? undefined : members.get(opener)
        if (space === undefined || group === undefined || members.has(tab.id)) return
        members.set(tab.id, space)
        await save()
        if (tab.groupId !== group) {
          const grouped = await chrome.tabs.group({ groupId: group, tabIds: [tab.id] }).then(() => true, () => false)
          if (!grouped) {
            const window = await chrome.windows.get(tab.windowId).catch(() => undefined)
            if (window?.type === 'popup' && !window.incognito && members.get(tab.id) === space) {
              popups.add(tab.id)
              await save()
            } else leave(tab.id)
          }
        }
        // From a tab that's let go of, it isn't attached either: the user may be in it (a sign-in).
        const targetInfo = attached.has(opener) ? undefined : await known(tab.id)
        noteLayout()
        if (members.get(tab.id) === space) emit('tabAdded', { space, tabId: tab.id, opener, ...(targetInfo && { targetInfo }) })
      })
    },
    // Dragged out of the Kothar group, a tab is the user's again. One dragged in stays the user's: no space opened it.
    onTabUpdated(tabId, change, tab) {
      if ('groupId' in change || ('url' in change && group !== undefined && tab?.groupId === group)) noteLayout()
      if (!('groupId' in change)) return
      // Where the tab is once any create in progress knows its group: the event may be older than that.
      void load()
        .then(() => creating)
        .then(async () => {
          if (!members.has(tabId)) return
          const tab = await chrome.tabs.get(tabId).catch(() => undefined)
          if (!tab || !inPlace(tab, group)) leave(tabId)
        })
    },
    onTabActivated({ tabId, windowId }) {
      if (!pushy.delete(tabId)) fronts.set(windowId, tabId)
    },
    // Remembers whether the user keeps the group folded, for when it's made again. Chrome unfolds it by itself only to put
    // one of its tabs in front (a page's new tab, show_browser, the user going to one), while a click on its label leaves
    // the tab in front as it was (measured on Chromium 159): so unfolded with none of its tabs in front, the user did it.
    onGroupUpdated({ id, title, collapsed, windowId }) {
      // Just made, and not named or folded yet.
      if (!title) return
      const front = chrome.tabs.query({ active: true, windowId }).catch(() => [])
      void load()
        .then(() => creating)
        .then(async () => {
          const [tab] = await front
          if (id === group && (collapsed || tab?.groupId !== id)) await chrome.storage.local.set({ folded: collapsed })
        })
    },
    onTabMoved() {
      if (group !== undefined) noteLayout()
    },
    // closing: with its window. Chrome quitting closes them all so, and what's written must stay as it was for its restart.
    onTabRemoved(tabId, closing) {
      if (group !== undefined && !closing?.isWindowClosing) noteLayout()
      attached.delete(tabId)
      allEvents.delete(tabId)
      watched.delete(tabId)
      pushy.delete(tabId)
      // A tab closed while the service worker slept wakes it with this, before its saved tabs are read: once they are,
      // the tab goes from them too, so they don't keep growing with tabs long gone.
      if (members.has(tabId)) leave(tabId)
      else void load().then(() => leave(tabId))
    },
    onGroupRemoved(removed) {
      void load().then(() => {
        if (removed.id !== group) return
        group = undefined
        for (const tabId of [...members.keys()]) leave(tabId)
        void save()
      })
    },
    onDebuggerEvent(source, method, params) {
      if (source.tabId === undefined || !members.has(source.tabId)) return
      if (!FORWARDED.has(method) && !allEvents.has(source.tabId) && !watched.get(source.tabId)?.has(method)) return
      emit('event', { tabId: source.tabId, sessionId: source.sessionId, method, params })
    },
    // The user clicked Cancel on Chrome's debugging bar, or the tab went: agents lose the tab until they attach again.
    onDebuggerDetach(source, reason) {
      if (source.tabId !== undefined) watched.delete(source.tabId)
      if (source.tabId === undefined || !attached.delete(source.tabId)) return
      emit('detached', { tabId: source.tabId, reason })
    },
  }

  // From the popup.
  async function pair(code) {
    const pairing = parseCode(code)
    if (!pairing) throw new Error('That isn’t a Kothar pairing code. Copy it from Kothar’s Settings → Browser.')
    await chrome.storage.local.set({ pairing })
    await chrome.storage.local.remove('unpaired')
    // A try already under way read the old code: it ends first, then this one starts over with the new.
    await connecting?.catch(() => {})
    disconnect()
    await connect()
  }
  async function unpair() {
    await chrome.storage.local.remove('pairing')
    await chrome.storage.local.set({ unpaired: true })
    await connecting?.catch(() => {})
    disconnect()
    status = 'unpaired'
  }

  return {
    call,
    connect,
    pair,
    unpair,
    events,
    get status() {
      return status
    },
  }
}
