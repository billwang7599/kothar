// What an agent may do in the browser: allowed, asked about, or refused. The browser may be the user's own Chrome, with
// every login they have, so this is the one place that decides. The tools (tools.ts) do as it says before anything
// reaches Chrome, and Kothar's two ways to Chrome (relay.ts, direct.ts) refuse by the same lists what no agent may send,
// in case anything else reaches them (endpointRefuses).
//
// Agents also get the raw protocol (browser_cdp) for what the other tools don't cover, on their own tab only (checkCdp):
//
// - Refused, whatever the user says: what reads or changes the whole browser rather than the page. Every cookie of
//   every site (and the page's own, which hold logins the page itself can't read), setting or clearing them, site
//   permissions, closing or crashing the browser, other tabs and browser contexts (the whole Target domain: tabs go
//   through browser_tabs, which keeps to the space), the machine (SystemInfo), downloads to a folder of the agent's
//   choosing, and bringing Chrome in front of the user (Page.bringToFront: show_browser is the way, which the user asks
//   for).
// - Allowed without asking: reading the page and acting on it, as a user at the keyboard could: DOM, CSS,
//   accessibility, running script in the page, input, navigating, screenshots, and reading the tab's own traffic.
// - Asks the user each time, though its domain is allowed: what brings something of the computer's into the page (a file,
//   the user's clipboard) or opens an address that isn't the web's (checkAddress).
// - Everything else asks the user, with a card showing the method and its parameters: intercepting or rewriting
//   requests (Fetch), turning off certificate checks, service workers, site storage that isn't a plain read, and any
//   method Kothar doesn't know.
//
// The other tools ask here too for what they share with it: an upload (checkUpload), an address (checkAddress), keys;
// and every tool for the user's own "Ask before each browser action" (checkAction), whose one card also says what the
// call would ask about by itself (checkCall).
import type { ExtensionPermissionRequest } from '@kothar/extension-api'
import { addressIn, type LocalFiles, pathIn } from './local-files.ts'

// ask: the card the user sees, and what they said no to, as the agent hears it. reads: it changes nothing, so a chat that
// may only read can still ask.
export type Ask = { verdict: 'ask'; card: ExtensionPermissionRequest; no?: string; reads?: boolean }
export type Verdict =
  | { verdict: 'allow' }
  | Ask
  | { verdict: 'refuse'; why: string }

// Where it happens: the tab's page, as the card names it, and the local files that open without asking (none: every file
// asks, on a tab where Kothar can't hold a local page to them).
export type Where = { page: string; files?: LocalFiles | undefined }

const ask = (name: string, summary: string, input: unknown, no: string): Verdict => ({ verdict: 'ask', card: { name, summary: `Browser: ${summary}`, kind: 'other', input }, no })

/** Any tool's call, before it runs: asked about when the user wants to see each one (askEach, a setting). */
export const checkAction = (name: string, said: string, input: unknown, { askEach, reads }: { askEach: boolean; reads: boolean }): Verdict =>
  askEach ? { verdict: 'ask', card: { name, summary: `Browser: ${name}${said ? ` ${said}` : ''}`, kind: 'other', input }, reads } : { verdict: 'allow' }

/**
 * One card for a call that's asked about anyway (action) and does things that ask by themselves (carried): it says
 * those, with the whole call beside them. steps: how many steps they're among, when there are several.
 */
export function checkCall(action: Verdict, carried: Ask[], steps?: number): Verdict {
  const first = carried[0]
  if (action.verdict !== 'ask' || !first) return action
  const said = carried.map(({ card }) => card.summary.replace(/^Browser: /, '')).join(', then ')
  const noes = [...new Set(carried.map(({ no }) => no).filter((no) => no !== undefined))].join(' and ')
  return {
    verdict: 'ask',
    card: {
      ...first.card,
      summary: `Browser: ${said}${steps === undefined ? '' : ` (among ${steps} steps)`}`,
      // Of several, each step's own input is in the call's.
      input: { ...(action.card.input as object), ...(steps === undefined && (first.card.input as object)) },
    },
    ...(noes && { no: noes }),
  }
}

/** A tab another chat is using: refused, unless the agent takes it on purpose (force). */
export const checkTaken = (tab: string, taken: boolean, force: boolean): Verdict =>
  taken && !force
    ? { verdict: 'refuse', why: `Tab ${tab} is another chat's tab: use your own, open a new one, or pass force: true to take it from that chat` }
    : { verdict: 'allow' }

/** The session a raw call goes to: only this chat's tab and its own frames. */
export const checkSession = (session: string, own: Iterable<string>): Verdict =>
  [...own].includes(session) ? { verdict: 'allow' } : { verdict: 'refuse', why: "That session isn't your tab's or one of its frames'" }

/** Files leaving the computer for the page: the user says yes to each upload. */
export const checkUpload = (files: unknown, { page }: Where): Verdict =>
  ask('browser_upload', `upload ${[files].flat().join(', ')} to ${page}`, { files, page }, 'the upload')

/** An address a tab is about to open. The web's open; one that reaches the computer, Chrome itself, or runs a script asks. */
export function checkAddress(url: string, { page, files }: Where = { page: '' }): Verdict {
  const address = addressIn(url)
  // One nobody can read asks, unless it's the web's: Chrome turns that down itself.
  if (address ? /^(https?|data|blob):$/.test(address.protocol) : /^\s*https?:/i.test(url)) return { verdict: 'allow' }
  if (address?.protocol === 'about:' && address.pathname === 'blank') return { verdict: 'allow' }
  if (files?.opens(url)) return { verdict: 'allow' }
  const path = pathIn(url)
  const what = path !== undefined ? `open the local file ${path}` : address?.protocol === 'javascript:' ? `run a script on ${page}: ${url}` : `open ${url}`
  return ask('browser_open', what, { url }, 'opening it')
}

/** A tab that shows a local file nobody said yes to (a pop-up of a local page, one the user opened there). */
export const checkShown = (url: string, files: LocalFiles): Verdict =>
  pathIn(url) === undefined || files.loads(url, true) ? { verdict: 'allow' } : ask('browser_open', `use its tab, which shows the local file ${pathIn(url)}`, { url }, 'using this tab. browser_open can open another page in it')

/** A tab Kothar doesn't hold to its files, showing a local page or a blank one a local page opened: it may show any file. */
export function checkLoose(url: string): Verdict {
  const path = pathIn(url)
  return ask('browser_open', `use its tab, which ${path === undefined ? 'a local page opened and may show any local file' : `shows the local file ${path} and may show any other`}`, { url }, 'using this tab. browser_open can open another page in it')
}

// Alt 1, Control 2, Meta 4, Shift 8 (Input.dispatchKeyEvent).
const CONTROL_OR_META = 2 | 4
const SHIFT = 8

// Whether a key event pastes: an editing command it carries, Control or Meta with V, or Shift with Insert.
function pastes(event: Record<string, unknown>) {
  if (event.type === 'keyUp') return false
  if ([event.commands].flat().some((command) => /^\s*paste/i.test(String(command)))) return true
  const modifiers = Number(event.modifiers) || 0
  const isKey = (name: string, code: string, number: number) =>
    String(event.key).toLowerCase() === name || event.code === code || event.windowsVirtualKeyCode === number || event.nativeVirtualKeyCode === number
  return (!!(modifiers & CONTROL_OR_META) && isKey('v', 'KeyV', 86)) || (!!(modifiers & SHIFT) && isKey('insert', 'Insert', 45))
}

// A drag that carries files, or a link to one.
function dragged(data: unknown): unknown {
  const { files, items } = (data ?? {}) as { files?: unknown; items?: { mimeType?: unknown; data?: unknown }[] }
  if (given(files)) return files
  const links = (Array.isArray(items) ? items : []).flatMap((item) => (/uri-list/i.test(String(item?.mimeType)) ? String(item?.data).split(/[\r\n]+/) : []))
  const local = links.map(pathIn).filter((path) => path !== undefined)
  return local.length ? local : undefined
}

const given = (files: unknown) => files !== undefined && files !== null && !(Array.isArray(files) && !files.length)

// Calls in the allowed domains and methods that need a yes for what they carry; undefined: nothing in it does.
const CARRIES: Record<string, (params: Record<string, unknown>, where: Where) => Verdict | undefined> = {
  'DOM.setFileInputFiles': ({ files }, where) => (given(files) ? checkUpload(files, where) : undefined),
  'Input.dispatchDragEvent': ({ data }, where) => (given(dragged(data)) ? checkUpload(dragged(data), where) : undefined),
  'Input.dispatchKeyEvent': (event, { page }) => (pastes(event) ? ask('browser_paste', `paste your clipboard into ${page}`, { page }, 'the paste') : undefined),
  // In a frame of a web page, a local page is a page of its own to Chrome, which Kothar doesn't hold to its files.
  'Page.navigate': (params, { page, files }) => {
    if (params.url === undefined) return undefined
    const verdict = checkAddress(String(params.url ?? ''), { page, files: params.frameId ? undefined : files })
    return verdict.verdict === 'ask' ? { ...verdict, card: { ...verdict.card, name: 'browser_cdp', input: { method: 'Page.navigate', params } } } : verdict
  },
  // A world with access past the page's own site (Chrome spells it so).
  'Page.createIsolatedWorld': (params) => (params.grantUniveralAccess || params.grantUniversalAccess ? askCdp('Page.createIsolatedWorld', params) : undefined),
}

const askCdp = (method: string, params: Record<string, unknown>) => ask('browser_cdp', `DevTools ${method}`, { method, params }, method)

export const REFUSED_METHODS: Record<string, string> = {
  'Network.getAllCookies': 'it reads every cookie of every site',
  'Network.getCookies': 'cookies hold logins, including ones the page itself is not allowed to read',
  'Network.setCookie': 'it changes cookies, which hold logins',
  'Network.setCookies': 'it changes cookies, which hold logins',
  'Network.deleteCookies': 'it changes cookies, which hold logins',
  'Network.clearBrowserCookies': "it clears every site's cookies",
  'Network.clearBrowserCache': "it clears the whole browser's cache",
  'Storage.getCookies': 'it reads every cookie of every site',
  'Storage.setCookies': 'it changes cookies, which hold logins',
  'Storage.clearCookies': "it clears every site's cookies",
  'Storage.clearDataForOrigin': "it deletes a site's stored data and logins",
  'Storage.clearDataForStorageKey': "it deletes a site's stored data and logins",
  'Page.setDownloadBehavior': 'it saves downloads to a folder of its choosing',
  'Page.bringToFront': "it brings Chrome in front of the user's work; to show them the tab, call show_browser",
}

export const REFUSED_DOMAINS: Record<string, string> = {
  Browser: 'it acts on the whole browser (closing it, its permissions, its windows and downloads)',
  Target: "it reaches tabs and browser contexts beyond this chat's tab; use browser_tabs",
  SystemInfo: 'it reads about the computer, not the page',
  Tethering: 'it opens ports on the computer',
  Extensions: "it reaches the browser's extensions",
  PWA: 'it installs or removes apps',
}

// Browser.getVersion only says which browser it is.
const ALLOWED_IN_REFUSED = new Set(['Browser.getVersion'])

// Domains whose methods read the page or act on it as a user could, but for what CARRIES picks out. Read whole against
// Chrome 159's protocol: a method here that takes a file, reads one, or acts outside the page belongs in CARRIES.
const PAGE_DOMAINS = new Set([
  'DOM', 'DOMSnapshot', 'CSS', 'Accessibility', 'Runtime', 'Input', 'Overlay', 'Log', 'Console', 'Performance',
  'PerformanceTimeline', 'Animation', 'LayerTree', 'DOMDebugger', 'Emulation', 'Audits', 'Media', 'WebAudio', 'Inspector',
  'HeadlessExperimental', 'IO',
])

const PAGE_METHODS = new Set([
  'Page.enable', 'Page.disable', 'Page.navigate', 'Page.reload', 'Page.stopLoading', 'Page.getFrameTree',
  'Page.getResourceTree', 'Page.getResourceContent', 'Page.getLayoutMetrics', 'Page.getNavigationHistory',
  'Page.navigateToHistoryEntry', 'Page.captureScreenshot', 'Page.printToPDF',
  'Page.handleJavaScriptDialog', 'Page.setLifecycleEventsEnabled', 'Page.getAppManifest', 'Page.searchInResource',
  'Page.startScreencast', 'Page.stopScreencast', 'Page.screencastFrameAck', 'Page.createIsolatedWorld',
  'Page.addScriptToEvaluateOnNewDocument', 'Page.removeScriptToEvaluateOnNewDocument', 'Page.setBypassCSP',
  'Page.getFrameOwner', 'Network.enable', 'Network.disable', 'Network.getResponseBody', 'Network.getRequestPostData',
  'Network.emulateNetworkConditions', 'Network.setCacheDisabled', 'Network.setBypassServiceWorker',
  'Storage.getStorageKeyForFrame', 'Storage.getUsageAndQuota',
])

// Reads of site storage the page itself could make.
const STORAGE_READS = /^(DOMStorage|IndexedDB|CacheStorage)\.(enable|disable|get\w*|request\w*)$/

const domainOf = (method: string) => method.split('.')[0]!

// Why no agent may send this, whatever it carries; undefined: it may, or the user is asked.
function refused(method: string): string | undefined {
  if (!/^[A-Z][A-Za-z]*\.[a-zA-Z]+$/.test(method)) return 'it is not a DevTools method name (Domain.method)'
  return REFUSED_METHODS[method] ?? (ALLOWED_IN_REFUSED.has(method) ? undefined : REFUSED_DOMAINS[domainOf(method)])
}

// What Kothar's own client (client.ts) needs of the refused domains; the tools never let an agent send them. On no tab,
// the endpoint answers each itself, for the space's own tabs alone: none is passed to Chrome as it came. On a tab, they
// reach its frames.
export const ENDPOINT_ANSWERS = new Set([
  'Browser.getVersion', 'Browser.setDownloadBehavior', 'Target.setDiscoverTargets', 'Target.getBrowserContexts',
  'Target.getTargetInfo', 'Target.setAutoAttach', 'Target.createTarget', 'Target.closeTarget', 'Target.activateTarget',
])
export const TAB_NEEDS = new Set(['Target.setAutoAttach', 'Target.getTargetInfo'])

/** Whether a way to Chrome turns a call down: what no agent may send, and any call on no tab that it doesn't answer. */
export function endpointRefuses(method: string, onTab: boolean): boolean {
  // Kothar's own (ALL_EVENTS, WATCH_EVENTS, UNSEEN), which Chrome doesn't know.
  if (method.startsWith('Kothar.')) return false
  if (!onTab) return !ENDPOINT_ANSWERS.has(method)
  return refused(method) !== undefined && !TAB_NEEDS.has(method)
}

export function checkCdp(method: string, params: Record<string, unknown> = {}, where: Where = { page: '' }): Verdict {
  const why = refused(method)
  if (why) return { verdict: 'refuse', why }
  const domain = domainOf(method)
  if (ALLOWED_IN_REFUSED.has(method) || PAGE_DOMAINS.has(domain) || PAGE_METHODS.has(method) || STORAGE_READS.test(method)) {
    return CARRIES[method]?.(params, where) ?? { verdict: 'allow' }
  }
  return askCdp(method, params)
}
