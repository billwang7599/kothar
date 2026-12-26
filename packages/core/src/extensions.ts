import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Extension, ExtensionHost, ExtensionManifest, ExtensionPanel, ExtensionUse, ExtensionValues } from '@kothar/extension-api'
import { type CommunityInstall, installedExtensions, EXTENSION_MAIN } from './marketplace.ts'
import { approvalsFor, logHistory, reviewOf } from './approvals.ts'
import { checkIcons, iconRef } from './icons.ts'
import type { Described } from '@kothar/extension-api/protocol'
import { inProcessExtension, processBlocker, rpcExtension } from './extension-rpc.ts'
import { describeInProcess, processLaunch } from './extension-process.ts'
import { localMachine } from './machine.ts'
import type { Machine } from './shared.ts'
import { EXTENSION_USES, type InstalledItem, type PanelTab, settingProblem, sortUses } from './shared.ts'

const MISSING_PACKAGE = /^Cannot find (?:package|module) '((?:@[^/']+\/)?[^/'.:][^/':]*)(?:\/[^']*)?'/

export function loadErrorOf(error: unknown, community = false) {
  if (!(error instanceof Error)) return String(error)
  const notFound = ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'].includes(String((error as NodeJS.ErrnoException).code))
  const missing = notFound && MISSING_PACKAGE.exec(error.message)
  if (!missing) return error.message
  // A community extension's main.mjs must carry its packages; nothing installs them for it.
  if (community) return `it imports ${missing[1]}, which its main.mjs doesn't bundle`
  return `${missing[1]} isn't installed. Run npm install in the Kothar folder, then restart Kothar.`
}

export async function loadExtensions(dir: string) {
  const extensions: Extension[] = []
  const brokenExtensions: { id: string; loadError: string }[] = []
  if (!existsSync(dir)) return { extensions, brokenExtensions }
  for (const id of readdirSync(dir).sort()) {
    const entry = join(dir, id, 'index.ts')
    if (!existsSync(entry)) continue
    try {
      const extension: Extension | undefined = (await import(pathToFileURL(entry).href)).default
      if (!extension) throw new Error('it has no default export')
      if (extension.id !== id) throw new Error(`its id "${extension.id}" is not its folder's name`)
      if (extension.settings?.some((s) => s.key === 'enabled')) throw new Error('"enabled" is not a setting key')
      checkIcons(extension)
      extensions.push(extension)
    } catch (error) {
      console.error(`Skipped the extension in ${join(dir, id)}: ${error instanceof Error ? error.message : error}`)
      brokenExtensions.push({ id, loadError: loadErrorOf(error) })
    }
  }
  return { extensions, brokenExtensions }
}

// needs: whether an extension a setting requires runs now; a setting whose extension doesn't reads as its default.
export const valuesOf = (
  extension: Extension,
  saved: Record<string, unknown> = {},
  list = extension.settings,
  needs?: (id: string) => boolean,
): ExtensionValues =>
  Object.fromEntries(
    (list ?? []).map((setting) => {
      if (setting.requires !== undefined && needs && !needs(setting.requires)) return [setting.key, setting.default]
      const value = saved[setting.key]
      const blank = setting.type === 'text' && !String(value).trim()
      return [setting.key, blank || settingProblem(setting, value) ? setting.default : (value as ExtensionValues[string])]
    }),
  )

// What each Extension field needs listed in a community extension's manifest. The out-of-process protocol's hook
// table (@kothar/extension-api/protocol) must agree; extension-protocol.test.ts checks it.
export const FIELD_USES: [keyof Extension, ExtensionUse][] = [
  ['tools', 'tools'],
  ['toolsFor', 'tools'],
  ['mcpServers', 'mcpServers'],
  ['instructions', 'instructions'],
  ['prompts', 'instructions'],
  ['onTurnSent', 'readChats'],
  ['onActivity', 'readChats'],
  ['onUsage', 'readChats'],
  ['onPermissionRequested', 'permissions'],
  ['turnOptions', 'permissions'],
  ['transformMessage', 'transforms'],
  ['transformOutput', 'transforms'],
  ['onEvent', 'events'],
  ['onTurnStarted', 'events'],
  ['onTurnCompleted', 'events'],
  ['onStatusChanged', 'events'],
  ['onSessionEnded', 'events'],
  ['onChatCreated', 'events'],
  ['onChatRemoved', 'events'],
  ['onChatArchived', 'events'],
  ['onMessagesRemoved', 'events'],
  ['onSpaceRemoved', 'events'],
  ['onLimitReached', 'events'],
  ['watchesLimits', 'events'],
  ['panels', 'panels'],
  ['fileOpener', 'panels'],
  ['commands', 'commands'],
  ['statusLine', 'commands'],
  ['messageActions', 'commands'],
  ['messageDetails', 'panels'],
  ['noteViews', 'panels'],
  ['marketplace', 'panels'],
  ['composerToggles', 'commands'],
  ['settings', 'settings'],
  ['spaceSettings', 'settings'],
  ['migrateSettings', 'settings'],
  ['upgrades', 'settings'],
  ['settingsView', 'settings'],
  ['onSettingsChanged', 'settings'],
  ['chats', 'chats'],
  ['setup', 'setup'],
  ['memory', 'memory'],
  ['importSetup', 'settings'],
  ['findSetup', 'settings'],
  ['onStart', 'events'],
  ['onDependencyChanged', 'events'],
  ['onStop', 'events'],
  ['onWaitAction', 'panels'],
  ['processes', 'panels'],
  ['onProcessAction', 'panels'],
  ['onProcessesChanged', 'panels'],
]

// What the UI gets of a panel: where it shows, its keys and whether it has a launcher in the left sidebar. Anything else an
// extension put there is dropped, and a placement, shortcut or launcher of the wrong kind is left out.
//
// Its title: anything the sidebars show (a tab, a dock that's also a tab, a launcher) is called what its extension is
// called (Extension.name, as Settings' Installed rows list it), so a tab's hint, its heading and the extension can never
// disagree. Only a popup or dock with no tab or launcher, or a Context section, has a title of its own (falling back to
// the name).
//
// Its icon is any of Kothar's or one of the extension's own (given the extension rather than its id).
export function panelTabOf(extension: string | Pick<Extension, 'id' | 'icons'>, panel: ExtensionPanel, name: string): PanelTab {
  const owner = typeof extension === 'string' ? { id: extension } : extension
  const { id, placement, shortcut, launcher, tab } = panel
  // An icon that's neither Kothar's nor the extension's is dropped, so the tab falls back to a letter rather than a blank.
  const icon = iconRef(owner, panel.icon)
  const inSidebar =
    placement === undefined || placement === 'tab' || (placement === 'dock' && tab !== false) || (placement === 'popup' && launcher === true)
  const own = typeof panel.title === 'string' && panel.title.trim() ? panel.title.trim() : undefined
  return {
    extension: owner.id,
    id,
    title: inSidebar || !own ? name : own,
    ...(icon && { icon }),
    ...((placement === 'popup' || placement === 'dock' || placement === 'header') && { placement }),
    ...(placement === 'popup' && panel.size === 'full' && { size: 'full' as const }),
    // A header button has no keys or launcher: it's in view in the chat's header.
    ...(placement !== 'header' && typeof shortcut === 'string' && shortcut.trim() && { shortcut: shortcut.trim() }),
    ...(placement !== 'header' && launcher === true && { launcher }),
    ...(placement === 'dock' && tab === false && { tab: false as const }),
  }
}

// Core features whose tools a community extension may run through host.callTool only when its manifest also lists a
// use of their own, by the feature's extension id. Browser acts as the user in their signed-in Chrome, so the install
// confirm names it as its own tag rather than hiding it under "Agent tools".
export const TOOL_USES: Readonly<Record<string, ExtensionUse>> = { browser: 'browser' }

// What each host call needs listed. FREE_HOST_CALLS need nothing; any other call is refused. The out-of-process
// protocol's host table (@kothar/extension-api/protocol) must agree; extension-protocol.test.ts checks it.
export const HOST_USES: Partial<Record<keyof ExtensionHost, ExtensionUse>> = {
  chats: 'readChats',
  chat: 'readChats',
  read: 'readChats',
  space: 'readChats',
  reviewSubagent: 'reviewSubagents',
  messages: 'readChats',
  message: 'readChats',
  usage: 'readChats',
  spaceValues: 'settings',
  setSpaceValue: 'settings',
  reaches: 'readChats',
  reachable: 'readChats',
  chatStorage: 'chatFiles',
  everyChatStorage: 'chatFiles',
  home: 'files',
  complete: 'models',
  send: 'sendMessages',
  report: 'sendMessages',
  createChat: 'sendMessages',
  retry: 'sendMessages',
  continue: 'sendMessages',
  interrupt: 'sendMessages',
  accounts: 'accounts',
  useAccount: 'accounts',
  skipEngine: 'accounts',
  run: 'run',
  spawn: 'run',
  openTerminal: 'run',
  reveal: 'run',
  openInEditor: 'run',
  addContextFile: 'sendMessages',
  addInstruction: 'sendMessages',
  globalInstructions: 'memory',
  wait: 'panels',
  showPanel: 'panels',
  closePanel: 'panels',
  openChat: 'panels',
  endWait: 'panels',
  askUser: 'panels',
  processes: 'panels',
  processAction: 'panels',
  processesChanged: 'panels',
  callTool: 'tools',
  requestPermission: 'permissions',
  toggled: 'commands',
  setToggle: 'commands',
}

// Host calls any extension may make: its own storage, notes and errors in chats, notifications, redrawing its panels,
// the clock.
export const FREE_HOST_CALLS: readonly (keyof ExtensionHost)[] = [
  'note',
  'changed',
  'error',
  'notify',
  'storage',
  'refresh',
  'now',
  'whenOnline',
  'prompt',
  'activity',
  'extensionEnabled',
  'provide',
  'use',
  'estimateTokens',
  'time',
]

// What Node's own APIs in a community extension's main.mjs need listed, read from its text before it's imported. This
// catches an honest author who forgot to list a use; it isn't a sandbox (code can reach Node in ways no text check
// sees). Module names count only where they're loaded (import, from, require), and calls only outside strings and
// comments, so a method named fetch, a comment or a plain list of names isn't a use. The escape hatches that load Node
// modules by name need all three.
const MODULE = (names: string) => new RegExp(`(?:\\bimport\\s*\\(?|\\bfrom|\\brequire\\s*\\()\\s*['"\`](?:node:)?(?:${names})['"\`]`)
const NODE_MODULES: [RegExp, ExtensionUse[]][] = [
  [MODULE('child_process|worker_threads|cluster'), ['run']],
  [MODULE('https?|http2|net|tls|dgram|dns(?:/promises)?|undici'), ['network']],
  [MODULE('fs(?:/promises)?'), ['files']],
]
const NODE_CALLS: [RegExp, ExtensionUse[]][] = [
  [
    // Not a method of that name being defined (a parser's fetch() { … }, as KaTeX and Mermaid bundle).
    /(?:(?<![\w$.])|\b(?:globalThis|global|self|window)\s*\.\s*)(?:fetch|WebSocket|EventSource|XMLHttpRequest)\s*\((?![^()]*\)\s*\{)|\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest)\b/,
    ['network'],
  ],
  [/\b(?:getBuiltinModule|createRequire)\s*\(|\bprocess\s*\.\s*(?:binding|_linkedBinding|dlopen)\b/, ['run', 'network', 'files']],
]

// The source without its comments (code), and without the text inside its strings and regex literals too (bare).
// Escapes are skipped, a / starts a regex where an expression can start (after an operator, an opening bracket or a
// keyword such as return; not after a name, number or closing parenthesis, where it divides), and a template's ${…}
// is read as code. A bundled library's regex holding a quote, such as /["&'<>]/, would otherwise open a string that
// hides the code after it.
// When the reading goes wrong, it errs toward flagging: a quoted string can't cross a line, so one that does (or text
// left open at the end) means a misread, and bare keeps the strings' text then, so no call can hide in them.
const REGEX_AFTER = new Set('(,=:[!&|?{};+-*%<>~^')
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])
const regexCanStart = (code: string) => {
  let end = code.length
  while (end > 0 && /\s/.test(code[end - 1]!)) end--
  if (end === 0) return true
  const last = code[end - 1]!
  if (REGEX_AFTER.has(last)) return true
  if (!/[\w$]/.test(last)) return false
  let start = end
  while (start > 0 && /[\w$]/.test(code[start - 1]!)) start--
  return REGEX_AFTER_WORD.has(code.slice(start, end)) && code[start - 1] !== '.'
}
// Where the regex literal starting at i ends (just past its flags), or undefined if it isn't one: it runs to the first
// unescaped / outside a [class], on the same line.
const regexEnd = (source: string, i: number) => {
  let inClass = false
  for (let j = i + 1; j < source.length; j++) {
    const char = source[j]!
    if (char === '\n' || char === '\r') return undefined
    if (char === '\\') j++
    else if (char === '[') inClass = true
    else if (char === ']') inClass = false
    else if (char === '/' && !inClass) {
      let end = j + 1
      while (end < source.length && /[a-z]/i.test(source[end]!)) end++
      return end
    }
  }
  return undefined
}
function codeOf(source: string): { code: string; bare: string } {
  let code = ''
  let bare = ''
  let unblanked = ''
  let quote = ''
  let misread = false
  // The brace depth at each open template ${, so its closing } goes back into the template's text.
  const templates: number[] = []
  let depth = 0
  const keep = (text: string, blank = text) => {
    code += text
    bare += blank
    unblanked += text
  }
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    const next = source[i + 1]
    if (quote) {
      if (char === '\\') {
        keep(source.slice(i, i + 2), '  ')
        i++
      } else if (char === quote) {
        quote = ''
        keep(char)
      } else if (quote === '`' && char === '$' && next === '{') {
        templates.push(depth++)
        quote = ''
        keep('${')
        i++
      } else if ((char === '\n' || char === '\r') && quote !== '`') {
        misread = true
        quote = ''
        keep(char)
      } else {
        keep(char, char === '\n' ? char : ' ')
      }
      continue
    }
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      i = (end < 0 ? source.length : end) - 1
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = (end < 0 ? source.length : end + 2) - 1
      keep(' ')
      continue
    }
    if (char === '/' && regexCanStart(code)) {
      const end = regexEnd(source, i)
      if (end !== undefined) {
        const text = source.slice(i, end)
        keep(text, `/${' '.repeat(Math.max(0, text.lastIndexOf('/') - 1))}${text.slice(text.lastIndexOf('/'))}`)
        i = end - 1
        continue
      }
    }
    if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (templates.length && depth === templates[templates.length - 1]) {
        templates.pop()
        quote = '`'
      }
    }
    const kept = char === '\\' ? source.slice(i, i + 2) : char
    if (char === '\\') i++
    keep(kept)
  }
  if (quote || templates.length) misread = true
  return { code, bare: misread ? unblanked : bare }
}

export function nodeUsesOf(source: string): ExtensionUse[] {
  const { code, bare } = codeOf(source)
  return sortUses([
    ...NODE_MODULES.flatMap(([pattern, uses]) => (pattern.test(code) ? uses : [])),
    ...NODE_CALLS.flatMap(([pattern, uses]) => (pattern.test(bare) ? uses : [])),
  ])
}

// The host calls a community extension's main.mjs makes, read from its text before it's imported, like nodeUsesOf. A
// bundle rarely calls the host by that name alone: it keeps it as const h = context.host, passes it on as { host: h }
// or as an argument (spaceOf(context.host, id)), so those names count too, followed through function parameters until
// nothing new turns up. Only calls Kothar gives a use count. Like nodeUsesOf it's a check for an honest author who
// forgot a use, not a sandbox; guardHost still refuses whatever it misses.
const NAME = String.raw`[A-Za-z_$][\w$]*`
const escape = (name: string) => name.replace(/\$/g, '\\$')
const paramsOf = (list: string) => list.split(',').map((param) => param.trim().replace(/^\.\.\./, '').split(/[\s=:]/)[0]!)

export function hostCallsOf(source: string): (keyof ExtensionHost)[] {
  const { bare } = codeOf(source)
  const hosts = new Set(['host'])
  for (let grown = true; grown; ) {
    const size = hosts.size
    const names = [...hosts].map(escape).join('|')
    // An expression that is a host: a known name, or anything's .host, with nothing after it.
    const isHost = String.raw`(?:(?<![\w$.])(?:${names})|[\w$.?]*\.host)(?![\w$])(?!\s*(?:\??\.|\(|\[))`
    for (const m of bare.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+(${NAME})\s*=\s*${isHost}`, 'g'))) hosts.add(m[1]!)
    for (const m of bare.matchAll(new RegExp(String.raw`\bhost\s*:\s*(${NAME})(?![\w$])(?!\s*(?:\??\.|\(|\[))`, 'g'))) hosts.add(m[1]!)
    // Passed as an argument (to a function or a method): the parameter it lands in, wherever a function or method of that
    // name is defined. The arguments before it must be plain (no brackets), so the comma count is its place.
    for (const m of bare.matchAll(new RegExp(String.raw`(?<![\w$])(${NAME})\(((?:[^(){}\[\],]*,)*)\s*${isHost}\s*[,)]`, 'g'))) {
      const [, fn, before = ''] = m
      const at = before.split(',').length - 1
      const f = escape(fn!)
      const definitions = new RegExp(
        String.raw`(?:\b(?:const|let|var)\s+${f}\s*=\s*(?:async\s*)?(?:function\s*)?|\bfunction\s*\*?\s*${f}\s*|(?<![\w$.])${f}\s*:\s*(?:async\s*)?(?:function\s*)?|(?<![\w$.])${f}\s*(?=\([^()]*\)\s*\{))\(([^()]*)\)`,
        'g',
      )
      for (const d of bare.matchAll(definitions)) {
        const param = paramsOf(d[1]!)[at]
        if (param && new RegExp(`^${NAME}$`).test(param)) hosts.add(param)
      }
    }
    grown = hosts.size > size
  }
  const names = [...hosts].map(escape).join('|')
  const calls = new Set<keyof ExtensionHost>()
  for (const m of bare.matchAll(new RegExp(String.raw`(?:(?<![\w$.])(?:${names})|\.host)\s*\??\.\s*(${NAME})`, 'g'))) {
    if (Object.hasOwn(HOST_USES, m[1]!)) calls.add(m[1] as keyof ExtensionHost)
  }
  return [...calls].sort()
}

/** The uses the host calls in an extension's main.mjs need. */
export const hostUsesOf = (source: string): ExtensionUse[] => sortUses(hostCallsOf(source).map((call) => HOST_USES[call]!))

// The Extension fields an extension sets, as uses. Empty lists count as unset.
export function usesOf(extension: Extension): ExtensionUse[] {
  const set = (value: unknown) => value !== undefined && !(Array.isArray(value) && value.length === 0)
  return sortUses(FIELD_USES.filter(([field]) => set(extension[field])).map(([, use]) => use))
}

// A host that refuses calls the extension's manifest didn't list, and any call Kothar hasn't given a use: a host call
// added later is closed to community extensions until it's listed in HOST_USES or FREE_HOST_CALLS.
// Whether uses lets an extension do use. Chat files used to come with memory, so an extension written then, which lists
// memory, still gets them.
const listedIn = (uses: readonly ExtensionUse[]) => (use: ExtensionUse) =>
  uses.includes(use) || (use === 'chatFiles' && uses.includes('memory'))

// What an extension does that it didn't ask for, in plain words ("reads your chats and makes model calls on your
// accounts"), for a message that names the extension and says it needs an update.
const doesUnasked = (uses: readonly ExtensionUse[]) => {
  // Only the first letter lowered, so names keep theirs (MCP, Chrome).
  const said = uses.map((use) => EXTENSION_USES[use][0]!.toLowerCase() + EXTENSION_USES[use].slice(1))
  return said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said[0]
}

// Why a host call was refused, in plain words first; the part in brackets is for the extension's author.
export const refusalOf = (name: string, call: string, use: ExtensionUse | undefined) =>
  use
    ? `${name} needs an update: it ${doesUnasked([use])} without asking to. Update it in Settings (host.${call} needs "${use}" in its manifest's uses)`
    : `${name} needs an update: it uses something Kothar doesn't offer extensions from the Marketplace yet (host.${call})`

// A host that refuses calls the extension's manifest didn't list, and any call Kothar hasn't given a use: a host call
// added later is closed to community extensions until it's listed in HOST_USES or FREE_HOST_CALLS. The refusal says, in
// plain words first, that the extension needs an update, since that's what the user (or the agent telling them) can act
// on; the part in brackets is for its author.
export function guardHost(host: ExtensionHost, extension: { name: string }, uses: readonly ExtensionUse[]): ExtensionHost {
  const guarded = {} as Record<string, unknown>
  const listed = listedIn(uses)
  for (const call of Object.keys(host) as (keyof ExtensionHost)[]) {
    const use = HOST_USES[call]
    if (use ? listed(use) : FREE_HOST_CALLS.includes(call)) {
      guarded[call] = host[call]
      continue
    }
    const refuse = () => {
      throw new Error(refusalOf(extension.name, call, use))
    }
    // A value (host.home) refuses when it's read; a call when it's made.
    if (typeof host[call] === 'function') guarded[call] = refuse
    else Object.defineProperty(guarded, call, { get: refuse, enumerable: true })
  }
  return guarded as ExtensionHost
}

// A community extension installed in the garage. extension is set when this run of Kothar loaded it, which happens at
// startup (or, with KOTHAR_EXTENSION_RPC=1, when one that can swap is turned on: extension-hot-swap.ts) and only for
// extensions the user turned on; loadError says why one that's on didn't load, and held why one
// that's on wasn't imported at all: its files aren't the ones the user turned on.
export type CommunityExtension = CommunityInstall & { extension?: Extension; loadError?: string; held?: string }

// Loads <garage>/community/<id>/main.mjs for each extension that's on, and only while its files are the ones the user
// turned on (see approvals.ts). An extension that's off is never imported, so installing one runs none of its code.
// switchedOn is the extension's own switch alone (isOn also needs the Community extensions switch); it decides which
// extensions a garage without approvals yet carries over.
// It runs at startup, before the core opens, so the clock defaults here; tests pass their own. extensionProcesses: they
// run behind the extension protocol (KOTHAR_EXTENSION_RPC=1), as the core is then told too.
export async function loadCommunityExtensions(
  garage: string,
  isOn: (id: string) => boolean,
  switchedOn: (id: string) => boolean = isOn,
  { now = () => new Date(), extensionProcesses = false }: { now?: () => Date; extensionProcesses?: boolean } = {},
): Promise<CommunityExtension[]> {
  const loaded: CommunityExtension[] = []
  const installs = installedExtensions(garage)
  const approvals = approvalsFor(garage, now, installs, switchedOn)
  for (const install of installs) {
    const { manifest, dir } = install
    if (!isOn(manifest.id)) {
      loaded.push(install)
      continue
    }
    const held = reviewOf(approvals[manifest.id], install)
    if (held) {
      console.error(`Didn't start the community extension in ${dir}: ${held}`)
      logHistory(garage, now, { id: manifest.id, event: 'held', version: manifest.version, reason: held })
      loaded.push({ ...install, held })
      continue
    }
    try {
      loaded.push({ ...install, extension: await importCommunityExtension(garage, install, { extensionProcesses }) })
    } catch (error) {
      console.error(`Skipped the community extension in ${dir}: ${error instanceof Error ? error.message : error}`)
      loaded.push({ ...install, loadError: loadErrorOf(error, true) })
    }
  }
  return loaded
}

// Imports one installed community extension's main.mjs, after the checks that keep code that breaks its manifest from
// running, and returns the Extension the core uses: behind the extension protocol with KOTHAR_EXTENSION_RPC=1. Throws
// why it can't run. loadCommunityExtensions calls it at startup; with the protocol on, the core also calls it to start
// or update an extension without a restart (extension-hot-swap.ts). The caller checks the user turned these files on.
export async function importCommunityExtension(
  garage: string,
  install: CommunityInstall,
  { extensionProcesses, machine = localMachine }: { extensionProcesses: boolean; machine?: Machine },
): Promise<Extension> {
  const { manifest, dir } = install
  // Checked before import, so an extension that would break its list runs none of its code.
  const source = readFileSync(join(dir, EXTENSION_MAIN), 'utf8')
  const unlistedNode = nodeUsesOf(source).filter((use) => !manifest.uses.includes(use))
  if (unlistedNode.length) {
    const list = unlistedNode.map((use) => `"${use}" (${EXTENSION_USES[use].toLowerCase()})`).join(', ')
    throw new Error(`its main.mjs uses Node's own APIs for ${list} without listing it in its manifest`)
  }
  // Its host calls too, so one that would be refused mid-chat says so here, in Settings, before it runs.
  const unlistedHost = hostUsesOf(source).filter((use) => !listedIn(manifest.uses)(use))
  if (unlistedHost.length) {
    const list = unlistedHost.map((use) => `"${use}"`).join(', ')
    throw new Error(
      `${manifest.name} needs an update. It ${doesUnasked(unlistedHost)} without asking to, so Kothar won't start it until an update asks (its manifest's uses need ${list})`,
    )
  }
  // Node keeps every module it imported, so a core restarted in the same process (npm run dev), or one starting an
  // update without a restart, would get the old main.mjs back; the file's time and contents ask for the one on disk now.
  const at = `${statSync(join(dir, EXTENSION_MAIN)).mtimeMs}-${createHash('sha256').update(source).digest('hex').slice(0, 16)}`
  const storageDir = join(garage, 'extensions', manifest.id)
  // With KOTHAR_EXTENSION_RPC=1, one whose hooks can all wait for an answer runs in a process of its own (step 4), and
  // none of its code runs in Kothar's: what it is comes from its hello, heard once per version (describedOf).
  if (extensionProcesses) {
    const wire = { id: manifest.id, version: manifest.version, api: 1 as const, uses: manifest.uses, ...(manifest.background === true && { background: true }) }
    const launchOf = () => processLaunch({ machine, id: manifest.id, main: join(dir, EXTENSION_MAIN), manifest: wire, cwd: storageDir })
    const described = await describedOf(garage, manifest.id, at, () => {
      mkdirSync(storageDir, { recursive: true })
      return describeInProcess({ machine, id: manifest.id, main: join(dir, EXTENSION_MAIN), manifest: wire, cwd: storageDir })
    })
    if (!processBlocker(described)) {
      checkLoaded(described as unknown as Extension, manifest)
      mkdirSync(storageDir, { recursive: true })
      return rpcExtension({
        manifest,
        allows: listedIn(manifest.uses),
        described,
        storageDir,
        launch: launchOf,
        refusal: (call, use) => refusalOf(manifest.name, call, use),
      })
    }
  }
  const url = `${pathToFileURL(join(dir, EXTENSION_MAIN)).href}?at=${at}`
  const extension: Extension | undefined = (await import(url)).default
  if (!extension || typeof extension !== 'object') throw new Error('main.mjs has no default export')
  checkLoaded(extension, manifest)
  // Off by default: with KOTHAR_EXTENSION_RPC=1 it runs behind the extension protocol, in this process for now
  // (docs/plans/out-of-process-extensions.md, step 2).
  return extensionProcesses
    ? inProcessExtension(extension, manifest, {
        allows: listedIn(manifest.uses),
        storageDir,
        refusal: (call, use) => refusalOf(manifest.name, call, use),
      })
    : extension
}

// The checks a loaded extension passes before it runs: on its default export, or on its hello's description of it.
function checkLoaded(extension: Extension, manifest: ExtensionManifest) {
  if (extension.id !== manifest.id) throw new Error(`its id "${extension.id}" is not its manifest's "${manifest.id}"`)
  if (extension.settings?.some((s) => s.key === 'enabled')) throw new Error('"enabled" is not a setting key')
  checkIcons(extension)
  const unlisted = usesOf(extension).filter((use) => !manifest.uses.includes(use))
  if (unlisted.length) {
    throw new Error(`it uses ${unlisted.map((use) => `"${use}"`).join(', ')} without listing it in its manifest`)
  }
}

// What an installed version of an extension is, from its hello: kept in <garage>/extension-hellos/<id>.json by its
// files' time and contents, so Kothar starts no process at launch just to know it. Heard again when the files change.
const HELLOS_DIR = 'extension-hellos'
export async function describedOf(garage: string, id: string, at: string, hear: () => Promise<{ extension: Described<Extension> }>): Promise<Described<Extension>> {
  const file = join(garage, HELLOS_DIR, `${id}.json`)
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { at?: string; extension?: Described<Extension> }
    if (kept.at === at && kept.extension && typeof kept.extension === 'object') return kept.extension
  } catch {
    // Not heard yet, or unreadable: hear it again.
  }
  const { extension } = await hear()
  try {
    mkdirSync(join(garage, HELLOS_DIR), { recursive: true })
    writeFileSync(file, `${JSON.stringify({ at, extension })}\n`)
  } catch (error) {
    console.error(`Couldn't keep what ${id} is: ${error instanceof Error ? error.message : error}`)
  }
  return extension
}

/** The name of one of an extension's hooks: any of its members that's a function. */
export type ExtensionHook = {
  [K in keyof Extension]-?: NonNullable<Extension[K]> extends (...args: never[]) => unknown ? K : never
}[keyof Extension]

/** A community extension as the core keeps it: what's installed, the version running, and why it didn't load or start. */
export type CommunityEntry = { manifest: ExtensionManifest; item: InstalledItem; running?: string; starting?: true; loadError?: string; held?: string }

/** An extension that didn't load (off, or broken) as a stub with no hooks, so it can still be turned on or off. */
export const stubOf = ({ id, name, description }: ExtensionManifest): Extension => ({ id, name, description, enabledByDefault: false })
