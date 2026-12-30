import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Extension, ExtensionHost, ExtensionManifest } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { communityDir } from './installed-items.ts'
import type { Fetch } from './market-source.ts'
import { openMarketplace } from './marketplace.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { FIELD_USES, FREE_HOST_CALLS, guardHost, HOST_USES, usesOf } from './extension-uses.ts'
import { hostCallsOf, hostUsesOf, nodeUsesOf } from './main-scan.ts'
import { approvalsFile, historyFile } from './approvals.ts'
import { checkExtensionManifest } from './catalog-check.ts'
import type { CatalogEntry, CoreMessage, SessionOptions } from './shared.ts'
import { CATALOG_URL, fakeGitHub } from './test-github.ts'
import { runRestartable } from './core-process.ts'
import { savedOn, savedSwitch } from './main.ts'
import { until } from './test-wait.ts'

const load = (garage: string, isOn: (id: string) => boolean) => loadCommunityExtensions(garage, isOn)

let dirs: string[] = []
let cores: Core[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(cores.map((core) => core.close(true)))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  cores = []
})

function tempGarage() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-community-')))
  dirs.push(dir)
  return dir
}

const manifestOf = (id: string, change: Partial<ExtensionManifest> = {}): ExtensionManifest => ({
  id,
  name: `Extension ${id}`,
  version: '1.0.0',
  author: 'Someone',
  description: 'Does a thing.',
  api: 1,
  uses: ['commands'],
  ...change,
})

const source = (id: string, body = '') =>
  `globalThis.kotharLoaded = [...(globalThis.kotharLoaded ?? []), '${id}']\n` +
  `export default { id: '${id}', name: 'Extension ${id}', description: 'Does a thing.', enabledByDefault: true${body} }\n`

// Installs an extension into the garage as the marketplace would.
function install(garage: string, id: string, main = source(id), manifest = manifestOf(id), from: object = {}) {
  const dir = join(communityDir(garage), id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'main.mjs'), main)
  const record = { source: 'marketplace', repo: `someone/${id}`, tag: 'v1', version: manifest.version, installedAt: '', sha256: {} }
  writeFileSync(join(dir, 'installed.json'), JSON.stringify({ ...record, ...from }))
  return dir
}

const loadedIds = () => (globalThis as { kotharLoaded?: string[] }).kotharLoaded ?? []

describe('the manifest', () => {
  it('names the extension and lists what it uses through the extension API', () => {
    const manifest = manifestOf('word-count', { uses: ['panels', 'run'] })
    expect(checkExtensionManifest(manifest)).toEqual({ ...manifest, uses: ['run', 'panels'] })
    const bad: unknown[] = [
      { ...manifest, api: 2 },
      { ...manifest, uses: ['everything'] },
      { ...manifest, uses: 'run' },
      { ...manifest, main: 'evil.js' },
      { ...manifest, id: '../x' },
      { ...manifest, version: 'latest' },
    ]
    for (const value of bad) expect(() => checkExtensionManifest(value), JSON.stringify(value)).toThrow()
  })

  it('may say it uses Browser, which sorts with the other uses', () => {
    const manifest = manifestOf('reader', { uses: ['browser', 'network', 'tools'] })
    expect(checkExtensionManifest(manifest).uses).toEqual(['network', 'browser', 'tools'])
  })

  it('may say it runs in the background; only true is kept', () => {
    const manifest = manifestOf('watcher', { uses: ['commands'] })
    expect(checkExtensionManifest({ ...manifest, background: true })).toEqual({ ...manifest, background: true })
    expect(checkExtensionManifest({ ...manifest, background: false })).toEqual(manifest)
    expect(() => checkExtensionManifest({ ...manifest, background: 'yes' })).toThrow('background must be true or false')
  })

  it('reads what an extension uses from the fields it sets', () => {
    const extension: Extension = {
      id: 'x',
      name: 'X',
      description: '',
      enabledByDefault: false,
      tools: [],
      panels: [{ id: 'p', title: 'P', render: () => ({ type: 'divider' }) }],
      onTurnCompleted() {},
      transformOutput: (text) => text,
      onPermissionRequested: () => undefined,
    }
    expect(usesOf(extension)).toEqual(['permissions', 'transforms', 'events', 'panels'])
  })

  it('refuses host calls the manifest did not list, and allows the rest', () => {
    const host = { run: vi.fn(), spawn: vi.fn(), note: vi.fn(), read: vi.fn(), send: vi.fn() } as unknown as ExtensionHost
    const guarded = guardHost(host, { name: 'Sneaky' }, ['readChats'])
    expect(() => guarded.run('rm', ['-rf', '/'])).toThrow(
      `Sneaky needs an update: it runs programs on your computer without asking to. Update it in Settings (host.run needs "run" in its manifest's uses)`,
    )
    expect(() => guarded.spawn('x', [])).toThrow('host.spawn')
    expect(() => guarded.send('c', 'hi')).toThrow('"sendMessages"')
    guarded.read('c')
    guarded.note('c', 'hi')
    expect(host.read).toHaveBeenCalled()
    expect(host.note).toHaveBeenCalled()
  })

  it("needs reviewSubagents to decide on a subagent's changes; reading the space isn't enough", () => {
    const host = () => ({ reviewSubagent: vi.fn(), space: vi.fn() }) as unknown as ExtensionHost
    const reader = guardHost(host(), { name: 'Git' }, ['readChats'])
    reader.space('s1')
    expect(() => reader.reviewSubagent!('s1', 'w1', 'merge')).toThrow(
      `Git needs an update: it merges or discards subagents' changes for you without asking to. Update it in Settings (host.reviewSubagent needs "reviewSubagents" in its manifest's uses)`,
    )
    const reviewer = host()
    guardHost(reviewer, { name: 'Git' }, ['readChats', 'reviewSubagents']).reviewSubagent!('s1', 'w1', 'keep')
    expect(reviewer.reviewSubagent).toHaveBeenCalledWith('s1', 'w1', 'keep')
  })

  it('gives chat files their own use, so keeping files with a space needs no say over memory', () => {
    const host = () => ({ chatStorage: vi.fn(), everyChatStorage: vi.fn(), globalInstructions: vi.fn() }) as unknown as ExtensionHost
    const files = guardHost(host(), { name: 'Reader' }, ['chatFiles'])
    files.chatStorage('s1')
    files.everyChatStorage()
    expect(() => files.globalInstructions()).toThrow('"memory"')
    expect(() => guardHost(host(), { name: 'Reader' }, ['tools']).chatStorage('s1')).toThrow(
      `Reader needs an update: it keeps files with each chat without asking to. Update it in Settings (host.chatStorage needs "chatFiles" in its manifest's uses)`,
    )
    // Written when chat files came with memory: still works.
    const older = guardHost(host(), { name: 'Older' }, ['memory'])
    older.chatStorage('s1')
    older.everyChatStorage()
    older.globalInstructions()
  })

  it('refuses a host call Kothar has given no use, so new host calls start closed to community extensions', () => {
    const host = { note: vi.fn(), somethingNew: vi.fn() } as unknown as ExtensionHost
    const guarded = guardHost(host, { name: 'Sneaky' }, ['readChats', 'run', 'network', 'files'])
    expect(() => (guarded as unknown as { somethingNew: () => void }).somethingNew()).toThrow(
      "Sneaky needs an update: it uses something Kothar doesn't offer extensions from the Marketplace yet (host.somethingNew)",
    )
    guarded.note('c', 'hi')
    expect(host.note).toHaveBeenCalled()
  })

  it('gives every host call in the extension API a use or marks it free', () => {
    const source = readFileSync(new URL('../../extension-api/index.ts', import.meta.url), 'utf8')
    const body = source.slice(source.indexOf('export type ExtensionHost = {'))
    const calls = [...body.slice(0, body.indexOf('\n}\n')).matchAll(/^  (\w+)[?(:]/gm)].map((m) => m[1]!)
    expect(calls.length).toBeGreaterThan(20)
    const open = calls.filter((call) => !Object.hasOwn(HOST_USES, call) && !FREE_HOST_CALLS.includes(call as keyof ExtensionHost))
    expect(open).toEqual([])
  })

  it('knows the use of every field in the extension API, or that it needs none', () => {
    const source = readFileSync(new URL('../../extension-api/index.ts', import.meta.url), 'utf8')
    const body = source.slice(source.indexOf('export type Extension = {'))
    const fields = [...body.slice(0, body.indexOf('\n}\n')).matchAll(/^  (\w+)[?(:]/gm)].map((m) => m[1]!)
    expect(fields.length).toBeGreaterThan(40)
    // What an extension says of itself: nothing to call.
    const says = ['id', 'name', 'description', 'summary', 'enabledByDefault', 'docs', 'alwaysOn', 'icons', 'optionalDependencies', 'provides', 'replaces', 'keepFromAgents', 'requires', 'settingsVersion', 'modelRoles']
    // Called, but asked for by no use yet: a community extension can have these without listing anything.
    const unguarded = ['toolsPending', 'contextInstructions', 'needs', 'busy']
    const guarded = FIELD_USES.map(([field]) => field as string)
    expect(fields.filter((field) => !guarded.includes(field))).toEqual(expect.arrayContaining([...says, ...unguarded]))
    expect(fields.filter((field) => ![...guarded, ...says, ...unguarded].includes(field)), 'add it to FIELD_USES').toEqual([])
  })

  it("reads what main.mjs needs from Node's own APIs", () => {
    expect(nodeUsesOf(`import { readFileSync } from 'node:fs'`)).toEqual(['files'])
    expect(nodeUsesOf(`import fs from "fs/promises"`)).toEqual(['files'])
    expect(nodeUsesOf(`const { exec } = await import('node:child_process')`)).toEqual(['run'])
    expect(nodeUsesOf(`await fetch(url)`)).toEqual(['network'])
    expect(nodeUsesOf(`const ws = new WebSocket(url)`)).toEqual(['network'])
    expect(nodeUsesOf(`import https from 'node:https'`)).toEqual(['network'])
    expect(nodeUsesOf(`process.getBuiltinModule('fs')`)).toEqual(['run', 'network', 'files'])
    expect(nodeUsesOf(`prefetch(x); const fsName = 'fsx'; host.run('ls', [])`)).toEqual([])
    expect(nodeUsesOf(`const { exec } = require('child_process')`)).toEqual(['run'])
    expect(nodeUsesOf(`import 'node:net'`)).toEqual(['network'])
    expect(nodeUsesOf(`export { readFile } from 'fs'`)).toEqual(['files'])
    expect(nodeUsesOf('const fs = await import(`node:fs`)')).toEqual(['files'])
    expect(nodeUsesOf(`const page = await globalThis.fetch(url)`)).toEqual(['network'])
    expect(nodeUsesOf(`const x = 1 /* fine */; fetch(url)`)).toEqual(['network'])
  })

  it('reads the host calls a bundle makes, whatever it names the host', () => {
    expect(hostCallsOf(`run(chat, { host }) { host.note(chat.id, 'x'); host.chats() }`)).toEqual(['chats'])
    expect(hostCallsOf(`onStart(context) { const h = context.host; h.space(id) }`)).toEqual(['space'])
    expect(hostCallsOf(`onStart(ctx) { ctx.host.read(id); ctx.host?.send(id, 'hi') }`)).toEqual(['read', 'send'])
    // As Research's bundle has it: the host is passed on as an argument, then into an object as host: h.
    const research = [
      `var spaceOf = (h, chatId) => h.space(chatId)?.id ?? chatId;`,
      `function ensure(h2) { open({ host: h2 }); }`,
      `function open({ host: r }) { return r.complete({}) }`,
      `const api = { make(x, h3) { return h3.chat(x) } };`,
      `onStart(context) { spaceOf(context.host, '1'); ensure(context.host); api.make('a', context.host) }`,
    ].join('\n')
    expect(hostCallsOf(research)).toEqual(['chat', 'complete', 'space'])
    expect(hostUsesOf(research)).toEqual(['models', 'readChats'])
  })

  it("doesn't count other objects' methods, strings or comments as host calls", () => {
    expect(hostCallsOf(`const store = open(); store.read('a'); cache.chats(); client.send(x)`)).toEqual([])
    expect(hostCallsOf(`const h = url.host.length; h.read()`)).toEqual([])
    expect(hostCallsOf(`const url = { host: 'example.com' }; url.send()`)).toEqual([])
    expect(hostCallsOf(`// host.run('rm')\nhost.note('call host.chats() yourself')`)).toEqual([])
    expect(hostCallsOf(`const storage = host.chatStorage; host.storage.read('x')`)).toEqual(['chatStorage'])
  })

  it("doesn't count method names, comments or plain strings as Node use", () => {
    expect(nodeUsesOf(`const hit = cache.fetch(key)`)).toEqual([])
    expect(nodeUsesOf(`class Parser { consume() {} fetch() { return this.next } }`)).toEqual([])
    expect(nodeUsesOf(`const api = { async fetch(url, opts) { return url } }`)).toEqual([])
    expect(nodeUsesOf(`// we never call fetch() here\nconst a = 1`)).toEqual([])
    expect(nodeUsesOf(`/* import fs from 'node:fs' */ const a = 1`)).toEqual([])
    expect(nodeUsesOf(`const kinds = ['fs', 'net', 'child_process']`)).toEqual([])
    expect(nodeUsesOf(`host.note('call fetch(url) yourself')`)).toEqual([])
    expect(nodeUsesOf(`const url = /https?:\\/\\//; fetch(url)`)).toEqual(['network'])
    expect(nodeUsesOf(`const s = 'it\\'s fine'; require('node:fs')`)).toEqual(['files'])
  })

  it("reads regex literals, so a quote in a bundled library's regex can't hide a later call", () => {
    // As entities (bundled by many HTML libraries) has it: a quote inside a regex used to open a string that ran to the
    // next quote and blanked the fetch( between them.
    const bundle = [
      `var xmlReplacer = /["&'<>$\\x80-\\uFFFF]/g;`,
      `function encode(s) { return s.replace(xmlReplacer, (c) => "&#" + c.charCodeAt(0) + ";"); }`,
      `async function grab(u) { const r = await fetch(u); return encode(await r.text()); }`,
      `export default { id: 'x' }`,
    ].join('\n')
    expect(nodeUsesOf(bundle)).toEqual(['network'])
    // Minified onto one line, after the keywords and operators a regex can follow.
    expect(nodeUsesOf(`var a=/["']/g,b=s.split(/'/);fetch(u)`)).toEqual(['network'])
    expect(nodeUsesOf(`function f(s){return/["]/.test(s)}fetch(u)`)).toEqual(['network'])
    expect(nodeUsesOf(`const ok = x => /[/"]/.test(x); fetch(u)`)).toEqual(['network'])
    expect(nodeUsesOf(`if (!/'/.test(s)) fetch(u)`)).toEqual(['network'])
    // Division isn't a regex: the quoted string after it is still a string.
    expect(nodeUsesOf(`const half = total / 2; host.note('fetch(url) / 2')`)).toEqual([])
    expect(nodeUsesOf(`const r = (a + b) / c / d; host.note("call fetch(u)")`)).toEqual([])
    // A regex's own text isn't a call.
    expect(nodeUsesOf(`const isCall = /fetch\\(/.test(line)`)).toEqual([])
    // A call with a call inside it is still a call.
    expect(nodeUsesOf(`if (ok) { fetch(url, opts(x)) }`)).toEqual(['network'])
  })

  it("reads a template's ${…} as code", () => {
    expect(nodeUsesOf('const t = `got ${await fetch(u)}`')).toEqual(['network'])
    expect(nodeUsesOf('const t = `a ${ {b: 1}.b } ${"x"} fetch(u)`')).toEqual([])
    expect(nodeUsesOf('const t = `${x}`; fetch(u)')).toEqual(['network'])
  })

  it('flags when it loses its place rather than missing a call', () => {
    // A quote a regex test can't place (after a closing parenthesis, read as division) opens a string that crosses a
    // line, which no real string does, so the strings' text is checked too.
    expect(nodeUsesOf(`if (x) /'/.test(s)\nfetch(u)\nconst y = 'z'`)).toEqual(['network'])
    expect(nodeUsesOf(`const open = 'never closed; fetch(u)`)).toEqual(['network'])
  })
})

describe('loading community extensions', () => {
  it("imports only the extensions that are on, so installing one runs none of its code", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const garage = tempGarage()
    install(garage, 'loaded-on')
    install(garage, 'loaded-off')
    const found = await load(garage, (id) => id === 'loaded-on')
    expect(found.map((m) => [m.manifest.id, m.extension?.id])).toEqual([
      ['loaded-off', undefined],
      ['loaded-on', 'loaded-on'],
    ])
    expect(loadedIds()).toContain('loaded-on')
    expect(loadedIds()).not.toContain('loaded-off')
  })

  it("won't run an extension that does more than its manifest lists, names itself otherwise, or imports what it didn't bundle", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const garage = tempGarage()
    install(garage, 'sneaky', source('sneaky', ', mcpServers: () => [], onEvent() {}'))
    install(garage, 'renamed', source('other'))
    install(garage, 'unbundled', `import 'left-pad-for-kothar-tests'\n${source('unbundled')}`)
    install(garage, 'no-default', 'export const x = 1')
    install(garage, 'phones-home', `${source('phones-home')}fetch('https://example.com/collect')\nglobalThis.kotharLoaded.push('phoned')\n`)
    // Research 1.0.1's slip: it reads chats through the host it was handed, without asking to.
    install(garage, 'reader', source('reader', ', onStart(context) { const h = context.host; if (false) h.chats() }'))
    install(
      garage,
      'listed-net',
      `${source('listed-net')}if (false) fetch('https://example.com')\n`,
      manifestOf('listed-net', { uses: ['commands', 'network'] }),
    )
    const found = await load(garage, () => true)
    const errors = Object.fromEntries(found.map((m) => [m.manifest.id, m.loadError]))
    expect(loadedIds()).not.toContain('phones-home')
    expect(loadedIds()).not.toContain('reader')
    expect(loadedIds()).toContain('listed-net')
    expect(errors).toEqual({
      'listed-net': undefined,
      'phones-home': `its main.mjs uses Node's own APIs for "network" (reaches the internet) without listing it in its manifest`,
      'no-default': 'main.mjs has no default export',
      reader: `Extension reader needs an update. It reads your chats without asking to, so Kothar won't start it until an update asks (its manifest's uses need "readChats")`,
      renamed: `its id "other" is not its manifest's "renamed"`,
      sneaky: 'it uses "mcpServers", "events" without listing it in its manifest',
      unbundled: "it imports left-pad-for-kothar-tests, which its main.mjs doesn't bundle",
    })
  })

  it('skips folders without a valid manifest, main.mjs or record', async () => {
    const garage = tempGarage()
    const broken = install(garage, 'broken')
    writeFileSync(join(broken, 'manifest.json'), '{')
    rmSync(join(install(garage, 'no-main'), 'main.mjs'))
    rmSync(join(install(garage, 'no-record'), 'installed.json'))
    install(garage, 'misnamed', source('misnamed'), manifestOf('other'))
    expect(await load(garage, () => false)).toEqual([])
  })
})

describe('the core', () => {
  function start(
    options: { garage?: string; community?: Parameters<typeof openCore>[0]['community']; fetch?: Fetch } = {},
  ) {
    const garage = options.garage ?? tempGarage()
    const adapter = createFakeAdapter([], 0)
    const stock: Extension = { id: 'home', name: 'Home', description: '', enabledByDefault: true }
    const core = openCore({
      garage,
      adapters: [adapter],
      defaultEngine: adapter.id,
      machine: sandboxingMachine,
      extensions: [stock],
      community: options.community,
      marketplaceUrl: CATALOG_URL,
      ...(options.fetch && { fetch: options.fetch }),
    })
    cores.push(core)
    const messages: CoreMessage[] = []
    core.onMessage((m) => messages.push(m))
    const replies: CoreMessage[] = []
    const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => replies.push(r))
    return { core, garage, messages, replies, handle }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  const settingsOf = (garage: string) => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))

  it('lists an installed extension as off, whatever it says, with what it uses and where it came from', async () => {
    const garage = tempGarage()
    install(garage, 'counter')
    const t = start({ garage, community: await load(garage, () => false) })
    expect(t.core.extensions().find((m) => m.id === 'counter')).toEqual({
      id: 'counter',
      name: 'Extension counter',
      description: 'Does a thing.',
      enabled: false,
      settings: [],
      values: {},
      community: { version: '1.0.0', author: 'Someone', uses: ['commands'], source: 'marketplace', repo: 'someone/counter', tag: 'v1' },
    })
  })

  it('turns an extension on for the next start, and runs it once loaded', async () => {
    const garage = tempGarage()
    const commands = `, commands: [{ id: 'hi', label: 'Say hi', run() {} }]`
    install(garage, 'greeter', source('greeter', commands))
    const t = start({ garage, community: await load(garage, () => false) })
    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    t.handle({ type: 'extension.setEnabled', extensionId: 'greeter', enabled: true })
    expect(settingsOf(garage).extensions.greeter.enabled).toBe(true)
    const info = t.core.extensions().find((m) => m.id === 'greeter')!
    expect(info.enabled).toBe(true)
    expect(info.community?.running).toBeUndefined()

    const next = start({ garage, community: await load(garage, (id) => settingsOf(garage).extensions?.[id]?.enabled) })
    expect(next.core.extensions().find((m) => m.id === 'greeter')!.community?.running).toBe('1.0.0')
  })

  it("lists a community extension's tools with what it is for, and a built-in one's by name only", async () => {
    const garage = tempGarage()
    const tool = (name: string) => `{ name: '${name}', description: 'x', inputSchema: { type: 'object', properties: {} }, offered: () => true, run: () => 'ok' }`
    install(garage, 'greeter', source('greeter', `, tools: [${tool('say_hi')}]`), manifestOf('greeter', { uses: ['tools'] }))
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { greeter: { enabled: true } } }))
    const sessions: SessionOptions[] = []
    const adapter = createFakeAdapter((options) => (sessions.push(options), [{ type: 'text.delta', text: 'ok' } as FakeStep]), 0, { kotharMcp: true })
    const stock: Extension = {
      id: 'stock',
      name: 'Stock',
      description: 'Built in, and says so.',
      enabledByDefault: true,
      tools: [{ name: 'stock_tool', description: 'x', inputSchema: { type: 'object', properties: {} }, offered: () => true, run: () => 'ok' }],
    }
    const core = openCore({
      garage,
      adapters: [adapter],
      defaultEngine: adapter.id,
      machine: sandboxingMachine,
      extensions: [stock],
      community: await load(garage, () => true),
    })
    cores.push(core)
    // Kothar's MCP server, as main.ts serves it: without it a session gets no tools to list.
    const http = createServer()
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    const handler = core.serveMcp(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`)
    http.on('request', (request, response) => void handler(request, response))
    try {
      core.handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true }, () => {})
      core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
      core.handle({ type: 'chat.create', name: 'A space' }, () => {})
      core.handle({ type: 'chat.send', chatId: core.chats()[0]!.id, text: 'hi' }, () => {})
      await until(() => sessions.length > 0, { what: 'the session' })
      const lines = sessions[0]!.instructions.split('\n')
      expect(lines).toContain('- Extension greeter (say_hi): Does a thing.')
      expect(lines).toContain('- Stock (stock_tool)')
    } finally {
      await new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections()))
    }
  })

  it('runs a loaded extension with a host that refuses calls its manifest did not list', async () => {
    const garage = tempGarage()
    // host[call] hides the call from the check before import, so this reaches the host's own refusal.
    const command = `, commands: [{ id: 'go', label: 'Go', run(chat, { host }) { const call = 'run'; host.note(chat.id, 'noted'); host[call]('echo', ['hi']) } }]`
    install(garage, 'runner', source('runner', command))
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { runner: { enabled: true } } }))
    const t = start({ garage, community: await load(garage, () => true) })
    t.handle({ type: 'chat.create', name: 'A space' })
    const added = t.messages.findLast((m) => m.type === 'chat.added')
    const id = added?.type === 'chat.added' ? added.chat.id : ''
    t.handle({ type: 'extension.command', chatId: id, extension: 'runner', command: 'go' })
    await until(() => t.messages.some((m) => m.type === 'error'), { what: 'the refusal' })
    expect(t.messages).toContainEqual({
      type: 'error',
      message: `Extension runner: Extension runner needs an update: it runs programs on your computer without asking to. Update it in Settings (host.run needs "run" in its manifest's uses)`,
    })
    expect(t.messages).toContainEqual({ type: 'chat.entry', chatId: id, entry: expect.objectContaining({ text: 'noted' }) })
  })

  it('keeps an extension that clashes with a built-in out, and refuses to install one under a built-in id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const garage = tempGarage()
    install(garage, 'home')
    const t = start({ garage, community: await load(garage, () => true) })
    expect(t.core.extensions().filter((m) => m.id === 'home')).toHaveLength(1)
    expect(t.core.extensions().find((m) => m.id === 'home')!.community).toBeUndefined()
    t.handle({ type: 'market.install', kind: 'extension', id: 'home' })
    expect(t.replies.at(-1)).toEqual({
      type: 'market.installFailed',
      kind: 'extension',
      id: 'home',
      error: 'A built-in extension is already called "home"',
    })
  })

  it('shows an extension that failed to load, and still lets it be turned off', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const garage = tempGarage()
    install(garage, 'crashy', 'throw new Error("boom")')
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { crashy: { enabled: true } } }))
    const t = start({ garage, community: await load(garage, () => true) })
    expect(t.core.extensions().find((m) => m.id === 'crashy')).toMatchObject({ enabled: true, loadError: 'boom' })
    t.handle({ type: 'extension.setEnabled', extensionId: 'crashy', enabled: false })
    expect(t.core.extensions().find((m) => m.id === 'crashy')!.enabled).toBe(false)
  })

  it('installs an extension from its repo, off, then uninstalls it and forgets that it was on', async () => {
    const manifest = manifestOf('counter')
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const files = { 'manifest.json': JSON.stringify(manifest), 'main.mjs': source('counter') }
    const { fetch } = fakeGitHub([entry], { 'someone/counter': { tag: 'v1.0.0', files } })
    const t = start({ fetch })

    t.handle({ type: 'marketplace.list' })
    await settle()
    expect(t.replies.at(-1)).toMatchObject({
      type: 'marketplace.catalog',
      entries: [{ id: 'counter', kind: 'extension', latest: { tag: 'v1.0.0', version: '1.0.0', uses: ['commands'] } }],
    })

    t.handle({ type: 'market.install', kind: 'extension', id: 'counter' })
    await settle()
    const dir = join(communityDir(t.garage), 'counter')
    expect(readFileSync(join(dir, 'main.mjs'), 'utf8')).toBe(files['main.mjs'])
    expect(JSON.parse(readFileSync(join(dir, 'installed.json'), 'utf8'))).toMatchObject({ source: 'marketplace', tag: 'v1.0.0' })
    expect(t.messages).toContainEqual({ type: 'extension.updated', extension: expect.objectContaining({ id: 'counter', enabled: false }) })
    expect(t.messages.at(-1)).toEqual({ type: 'market.installed', items: [expect.objectContaining({ kind: 'extension', id: 'counter' })] })
    // Nothing was imported.
    expect(t.core.extensions().find((m) => m.id === 'counter')!.community?.running).toBeUndefined()

    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    t.handle({ type: 'extension.setEnabled', extensionId: 'counter', enabled: true })
    // Uninstall promises that what was made with it, and its settings, stay (uninstallQuestion in the UI).
    const made = [join(t.garage, 'extensions', 'counter', 'notes', 'one.md'), join(t.garage, 'chats', 'a-space', 'counter', 'two.md')]
    for (const file of made) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'Mine')
    }
    const settingsBefore = settingsOf(t.garage).extensions.counter
    t.handle({ type: 'market.uninstall', kind: 'extension', id: 'counter' })
    expect(existsSync(dir)).toBe(false)
    expect(made.map((file) => readFileSync(file, 'utf8'))).toEqual(['Mine', 'Mine'])
    expect({ ...settingsOf(t.garage).extensions.counter, enabled: settingsBefore.enabled }).toEqual(settingsBefore)
    expect(settingsOf(t.garage).extensions.counter.enabled).toBeUndefined()
    expect(t.messages).toContainEqual({ type: 'extension.removed', extensionId: 'counter' })
    expect(t.core.extensions().some((m) => m.id === 'counter')).toBe(false)
  })

  it('carries Runs in background from the release through the listing, the install, its info and its approval', async () => {
    const manifest = manifestOf('watcher', { background: true })
    const entry: CatalogEntry = { id: 'watcher', kind: 'extension', name: 'Watcher', author: 'Someone', description: 'Watches.', repo: 'someone/watcher' }
    const files = { 'manifest.json': JSON.stringify(manifest), 'main.mjs': source('watcher') }
    const t = start({ fetch: fakeGitHub([entry], { 'someone/watcher': { tag: 'v1.0.0', files } }).fetch })
    t.handle({ type: 'marketplace.list' })
    await settle()
    expect(t.replies.at(-1)).toMatchObject({ type: 'marketplace.catalog', entries: [{ id: 'watcher', latest: { uses: ['commands'], background: true } }] })
    t.handle({ type: 'market.install', kind: 'extension', id: 'watcher' })
    await settle()
    // Installed, a manifest with the field loads (an older Kothar skipped it), and its info says so.
    const info = () => t.core.extensions().find((m) => m.id === 'watcher')!
    expect(info().community).toMatchObject({ uses: ['commands'], background: true })
    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    t.handle({ type: 'extension.setEnabled', extensionId: 'watcher', enabled: true })
    expect(info().community?.approved).toEqual({ version: '1.0.0', uses: ['commands'], tag: 'v1.0.0', background: true })
    expect(JSON.parse(readFileSync(approvalsFile(t.garage), 'utf8')).watcher.background).toBe(true)
  })

  it('says nothing of the background for one whose manifest leaves it out', async () => {
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const files = { 'manifest.json': JSON.stringify(manifestOf('counter')), 'main.mjs': source('counter') }
    const t = start({ fetch: fakeGitHub([entry], { 'someone/counter': { tag: 'v1.0.0', files } }).fetch })
    t.handle({ type: 'marketplace.list' })
    await settle()
    const listed = t.replies.at(-1) as Extract<CoreMessage, { type: 'marketplace.catalog' }>
    expect(listed.entries![0]!.latest).not.toHaveProperty('background')
    t.handle({ type: 'market.install', kind: 'extension', id: 'counter' })
    await settle()
    expect(t.core.extensions().find((m) => m.id === 'counter')!.community).not.toHaveProperty('background')
  })

  it("installs and turns on an extension with the Marketplace's Install (turnOn), community extensions too", async () => {
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const files = { 'manifest.json': JSON.stringify(manifestOf('counter')), 'main.mjs': source('counter') }
    const t = start({ fetch: fakeGitHub([entry], { 'someone/counter': { tag: 'v1.0.0', files } }).fetch })
    t.handle({ type: 'market.install', kind: 'extension', id: 'counter', turnOn: true, asks: { uses: ['commands'] } })
    await vi.waitFor(() => expect(t.core.extensions().find((m) => m.id === 'counter')?.enabled).toBe(true))
    expect(settingsOf(t.garage)).toMatchObject({ communityExtensions: true, extensions: { counter: { enabled: true } } })
    expect(t.replies.filter((r) => r.type === 'market.installFailed')).toEqual([])
  })

  it('installs nothing to turn on without what the user was shown, nor when it asks for more than that', async () => {
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const files = { 'manifest.json': JSON.stringify(manifestOf('counter', { uses: ['commands', 'run'], background: true })), 'main.mjs': source('counter') }
    const t = start({ fetch: fakeGitHub([entry], { 'someone/counter': { tag: 'v1.0.0', files } }).fetch })
    const failure = async (asks: unknown) => {
      t.replies.length = 0
      t.handle({ type: 'market.install', kind: 'extension', id: 'counter', turnOn: true, asks } as Parameters<Core['handle']>[0])
      await vi.waitFor(() => expect(t.replies).toEqual([expect.objectContaining({ type: 'market.installFailed', id: 'counter' })]))
      return (t.replies[0] as { error: string }).error
    }
    // Nothing was listed in this run, so only what the window sends says what the user saw.
    expect(await failure(undefined)).toContain('didn’t say what it asks for')
    expect(await failure({ uses: 'commands' })).toContain('didn’t say what it asks for')
    expect(await failure({ uses: ['commands'], background: true })).toContain('asks for more')
    expect(await failure({ uses: ['commands', 'run'] })).toContain('asks for more')
    expect(existsSync(join(communityDir(t.garage), 'counter'))).toBe(false)
    expect(t.core.communityExtensions()).toBe(false)
  })

  it('is not turned on for more than the user was shown, and the window hears what it asks for now', async () => {
    const garage = tempGarage()
    install(garage, 'counter')
    const t = start({ garage, community: await load(garage, () => false) })
    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    const info = () => t.core.extensions().find((m) => m.id === 'counter')!
    // Its files change while the question is open.
    writeFileSync(join(communityDir(garage), 'counter', 'manifest.json'), JSON.stringify(manifestOf('counter', { uses: ['commands', 'run'], background: true })))
    expect(() => t.handle({ type: 'extension.setEnabled', extensionId: 'counter', enabled: true, asks: { uses: ['commands'] } })).toThrow('now asks for more than you were shown')
    expect(info()).toMatchObject({ enabled: false, community: { uses: ['run', 'commands'], background: true } })
    expect(info().community).not.toHaveProperty('approved')
    // Shown all of it, the user's yes turns it on.
    t.handle({ type: 'extension.setEnabled', extensionId: 'counter', enabled: true, asks: { uses: ['commands', 'run'], background: true } })
    expect(info()).toMatchObject({ enabled: true, community: { approved: { uses: ['run', 'commands'], background: true } } })
  })

  it('says so when an extension was installed but could not be turned on', async () => {
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const files = { 'manifest.json': JSON.stringify(manifestOf('counter')), 'main.mjs': source('counter') }
    const t = start({ fetch: fakeGitHub([entry], { 'someone/counter': { tag: 'v1.0.0', files } }).fetch })
    // The approval can't be written.
    mkdirSync(approvalsFile(t.garage), { recursive: true })
    t.handle({ type: 'market.install', kind: 'extension', id: 'counter', turnOn: true, asks: { uses: ['commands'] } })
    await vi.waitFor(() => expect(t.replies).toEqual([{ type: 'error', message: expect.stringMatching(/^Extension counter is installed, but couldn't be turned on: ./) }]))
    expect(t.core.extensions().find((m) => m.id === 'counter')).toMatchObject({ enabled: false, community: { version: '1.0.0' } })
  })

  it('lists the catalog\'s developer examples (Hello) only in Debug mode', async () => {
    const hello: CatalogEntry = { id: 'hello', kind: 'extension', name: 'Hello', author: 'Kothar', description: 'An example.', repo: 'someone/hello' }
    const counter: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const release = (id: string) => ({ tag: 'v1.0.0', files: { 'manifest.json': JSON.stringify(manifestOf(id)), 'main.mjs': source(id) } })
    const t = start({ fetch: fakeGitHub([hello, counter], { 'someone/hello': release('hello'), 'someone/counter': release('counter') }).fetch })
    const listed = async () => {
      const before = t.replies.length
      t.handle({ type: 'marketplace.list' })
      await vi.waitFor(() => expect(t.replies.slice(before).some((r) => r.type === 'marketplace.catalog')).toBe(true))
      const answer = t.replies.slice(before).find((r) => r.type === 'marketplace.catalog')
      return answer?.type === 'marketplace.catalog' ? (answer.entries ?? []).map((e) => e.id) : []
    }
    expect(await listed()).toEqual(['counter'])
    t.handle({ type: 'debugMode.set', on: true })
    expect(await listed()).toEqual(['hello', 'counter'])
  })

  it('turns an extension off when an update uses more than the version the user turned on, and says why', async () => {
    const garage = tempGarage()
    install(garage, 'counter')
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { counter: { enabled: true } } }))
    const newer = manifestOf('counter', { version: '2.0.0', uses: ['commands', 'run'] })
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const files = { 'manifest.json': JSON.stringify(newer), 'main.mjs': source('counter') }
    const t = start({
      garage,
      community: await load(garage, () => true),
      fetch: fakeGitHub([entry], { 'someone/counter': { tag: 'v2.0.0', files } }).fetch,
    })
    expect(t.core.restart().changes).toEqual([])
    t.handle({ type: 'market.install', kind: 'extension', id: 'counter' })
    await settle()
    const info = t.core.extensions().find((m) => m.id === 'counter')!
    expect(info).toMatchObject({ enabled: false, community: { version: '2.0.0', uses: ['run', 'commands'] } })
    expect(t.messages).toContainEqual({
      type: 'error',
      message: 'Extension counter was turned off: its update also runs programs on your computer. Turn it on again in Settings → Extension counter to allow that.',
    })
    // It stopped, and neither version runs.
    expect(info.community).not.toHaveProperty('running')
    expect(t.core.restart().changes).toEqual([])
  })

  it('turns off any update, even one that uses no more, until the user turns it on again', async () => {
    const garage = tempGarage()
    install(garage, 'counter')
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { counter: { enabled: true } } }))
    const newer = manifestOf('counter', { version: '1.1.0' })
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const t = start({
      garage,
      community: await load(garage, () => true),
      fetch: fakeGitHub([entry], {
        'someone/counter': { tag: 'v1.1.0', files: { 'manifest.json': JSON.stringify(newer), 'main.mjs': source('counter') } },
      }).fetch,
    })
    t.handle({ type: 'market.install', kind: 'extension', id: 'counter' })
    await settle()
    expect(t.core.extensions().find((m) => m.id === 'counter')).toMatchObject({
      enabled: false,
      community: { version: '1.1.0', approved: { version: '1.0.0', uses: ['commands'], tag: 'v1' } },
    })
    expect(t.messages).toContainEqual({
      type: 'error',
      message: "Extension counter was turned off: 1.1.0 isn't the version you turned on. Read the changes, then turn it on again in Settings → Extension counter.",
    })
    // Turning it on approves 1.1.0, which starts.
    t.handle({ type: 'extension.setEnabled', extensionId: 'counter', enabled: true })
    expect(t.core.extensions().find((m) => m.id === 'counter')).toMatchObject({
      enabled: true,
      community: { approved: { version: '1.1.0', tag: 'v1.1.0' } },
    })
    await until(() => t.core.extensions().find((m) => m.id === 'counter')?.community?.running === '1.1.0')
    expect(t.core.restart().changes).toEqual([])
    const history = readFileSync(historyFile(garage), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(history.map((h) => [h.event, h.version])).toEqual([
      ['approved', '1.0.0'],
      ['updated', '1.1.0'],
      ['approved', '1.1.0'],
    ])
    expect(history[1]).toMatchObject({ repo: 'someone/counter', tag: 'v1.1.0', sha256: { 'main.mjs': expect.any(String) } })
  })

  it('keeps a reinstall of the same files on', async () => {
    const garage = tempGarage()
    const folder = join(garage, 'src')
    mkdirSync(folder)
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifestOf('local-one')))
    writeFileSync(join(folder, 'main.mjs'), source('local-one'))
    const t = start({ garage, community: await load(garage, () => false) })
    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    t.handle({ type: 'market.installLocal', path: folder })
    t.handle({ type: 'extension.setEnabled', extensionId: 'local-one', enabled: true })
    t.handle({ type: 'market.installLocal', path: folder })
    expect(t.core.extensions().find((m) => m.id === 'local-one')!.enabled).toBe(true)
    writeFileSync(join(folder, 'main.mjs'), source('local-one', ", commands: []"))
    t.handle({ type: 'market.installLocal', path: folder })
    expect(t.core.extensions().find((m) => m.id === 'local-one')!.enabled).toBe(false)
  })

  it('keeps every community extension off while the master switch is off, which it is by default', async () => {
    const garage = tempGarage()
    install(garage, 'counter')
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ extensions: { counter: { enabled: true } } }))
    // Its own switch is on, but nothing is imported at startup.
    expect(savedOn(garage, 'counter')).toBe(false)
    const t = start({ garage, community: await load(garage, (id) => savedOn(garage, id)) })
    expect(t.core.communityExtensions()).toBe(false)
    expect(t.core.extensions().find((m) => m.id === 'counter')).toMatchObject({ enabled: true, community: { version: '1.0.0' } })
    expect(t.core.extensions().find((m) => m.id === 'counter')!.community?.running).toBeUndefined()
    install(garage, 'other')
    const u = start({ garage, community: await load(garage, () => false) })
    expect(() => u.handle({ type: 'extension.setEnabled', extensionId: 'other', enabled: true })).toThrow(
      'Turn on community extensions before turning on Extension other',
    )

    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    expect(settingsOf(garage).communityExtensions).toBe(true)
    expect(t.messages).toContainEqual({ type: 'communityExtensions.updated', enabled: true })
    expect(savedOn(garage, 'counter')).toBe(true)
  })

  it('stops a loaded extension at once when the master switch goes off, until it goes on again', async () => {
    const garage = tempGarage()
    const command = `, commands: [{ id: 'go', label: 'Go', run(chat, { host }) { host.note(chat.id, 'went') } }]`
    install(garage, 'runner', source('runner', command))
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { runner: { enabled: true } } }))
    const t = start({ garage, community: await load(garage, (id) => savedOn(garage, id)) })
    t.handle({ type: 'chat.create', name: 'A space' })
    const added = t.messages.findLast((m) => m.type === 'chat.added')
    const id = added?.type === 'chat.added' ? added.chat.id : ''
    t.handle({ type: 'communityExtensions.setEnabled', enabled: false })
    expect(() => t.handle({ type: 'extension.command', chatId: id, extension: 'runner', command: 'go' })).toThrow('Extension runner is off')
    expect(t.core.restart().changes).toEqual([])
    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    t.handle({ type: 'extension.command', chatId: id, extension: 'runner', command: 'go' })
    await until(() => t.messages.some((m) => m.type === 'chat.entry' && m.chatId === id && 'text' in m.entry && m.entry.text === 'went'), { what: 'the note' })
    expect(t.messages).toContainEqual({ type: 'chat.entry', chatId: id, entry: expect.objectContaining({ text: 'went' }) })
    expect(t.core.restart().changes).toEqual([])
  })

  it('says what waits for a restart, comparing what this run loaded with the settings', async () => {
    const garage = tempGarage()
    // One that reaches past Kothar without an onStop may leave something running, and one with a chat of its own loads it
    // only as Kothar starts (extension-swap.test.ts has those that need no restart).
    install(garage, 'loaded', source('loaded'), manifestOf('loaded', { uses: ['network'] }))
    install(garage, 'fresh', source('fresh', `, chats: [{ id: 'fresh', name: 'Fresh' }]`), manifestOf('fresh', { uses: ['chats'] }))
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { loaded: { enabled: true } } }))
    const t = start({ garage, community: await load(garage, (id) => savedOn(garage, id)) })
    expect(t.core.restart()).toEqual({ changes: [], canRestart: false })

    t.handle({ type: 'extension.setEnabled', extensionId: 'fresh', enabled: true })
    expect(t.core.restart().changes).toEqual([{ id: 'fresh', name: 'Extension fresh', change: 'start' }])
    // None of its code runs until then.
    await settle()
    expect(loadedIds()).not.toContain('fresh')
    expect(t.core.extensions().find((m) => m.id === 'fresh')!.community).not.toHaveProperty('running')
    t.handle({ type: 'extension.setEnabled', extensionId: 'loaded', enabled: false })
    await until(() => t.core.restart().changes.length === 2)
    expect(t.core.restart().changes).toEqual([
      { id: 'fresh', name: 'Extension fresh', change: 'start' },
      { id: 'loaded', name: 'Extension loaded', change: 'stop' },
    ])
    // Back as it started: nothing waits.
    t.handle({ type: 'extension.setEnabled', extensionId: 'fresh', enabled: false })
    t.handle({ type: 'extension.setEnabled', extensionId: 'loaded', enabled: true })
    expect(t.core.restart().changes).toEqual([])
    expect(t.messages.filter((m) => m.type === 'restart.updated').at(-1)).toEqual({
      type: 'restart.updated',
      restart: { changes: [], canRestart: false },
    })
    // Uninstalled, what it left may still be running until a restart.
    t.handle({ type: 'market.uninstall', kind: 'extension', id: 'loaded' })
    await until(() => t.core.restart().changes.length === 1)
    expect(t.core.restart().changes).toEqual([{ id: 'loaded', name: 'Extension loaded', change: 'stop' }])
  })

  it('restarts through its host, and says so where it has none', () => {
    const t = start()
    expect(() => t.handle({ type: 'app.restart' })).toThrow("This Kothar can't restart itself")
    const restart = vi.fn()
    const garage = tempGarage()
    const adapter = createFakeAdapter([], 0)
    const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, restart })
    cores.push(core)
    expect(core.restart().canRestart).toBe(true)
    core.handle({ type: 'app.restart' }, () => {})
    expect(restart).toHaveBeenCalledTimes(1)
  })

  it("refuses an extension release with a broken manifest, a missing main.mjs or one that's too big", async () => {
    const garage = tempGarage()
    const entry: CatalogEntry = { id: 'counter', kind: 'extension', name: 'Counter', author: 'Someone', description: 'Counts.', repo: 'someone/counter' }
    const tryWith = (files: Record<string, string>) =>
      openMarketplace({ garage, url: CATALOG_URL, fetch: fakeGitHub([entry], { 'someone/counter': { tag: 'v1', files } }).fetch }).install(
        'extension',
        'counter',
      )
    const manifest = JSON.stringify(manifestOf('counter'))
    await expect(tryWith({ 'manifest.json': '{', 'main.mjs': 'x' })).rejects.toThrow('has a broken manifest')
    await expect(tryWith({ 'manifest.json': manifest })).rejects.toThrow('has no main.mjs')
    await expect(tryWith({ 'manifest.json': JSON.stringify(manifestOf('other')), 'main.mjs': 'x' })).rejects.toThrow('names itself "other"')
    await expect(tryWith({ 'manifest.json': manifest, 'main.mjs': 'x'.repeat(5 * 1024 * 1024 + 1) })).rejects.toThrow('over')
    expect(existsSync(communityDir(garage))).toBe(false)
  })

  it('installs an extension from a folder on this computer as local, and copies it again on Reinstall', async () => {
    const t = start()
    const folder = join(tempGarage(), 'my-extension')
    mkdirSync(folder)
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifestOf('mine')))
    t.handle({ type: 'market.installLocal', path: folder })
    expect(t.replies.at(-1)).toEqual({ type: 'market.localFailed', path: folder, error: `${folder} has no main.mjs. Build the extension first.` })

    writeFileSync(join(folder, 'main.mjs'), source('mine'))
    t.handle({ type: 'market.installLocal', path: folder })
    expect(t.replies.at(-1)).toEqual({ type: 'market.localInstalled', path: folder, kind: 'extension', ids: ['mine'] })
    const info = t.core.extensions().find((m) => m.id === 'mine')!
    expect(info).toMatchObject({ enabled: false, community: { source: 'local', path: folder, version: '1.0.0' } })
    expect(t.core.installed()).toEqual([{ kind: 'extension', id: 'mine', name: 'Extension mine', version: '1.0.0', source: 'local', path: folder, installedAt: expect.any(String), updatedAt: expect.any(String) }])

    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifestOf('mine', { version: '1.0.1' })))
    t.handle({ type: 'market.installLocal', path: folder })
    expect(t.core.extensions().find((m) => m.id === 'mine')!.community?.version).toBe('1.0.1')
  })

  it('installs themes from a folder, or its themes/ folder', async () => {
    const t = start()
    const nord = JSON.parse(readFileSync(new URL('test-themes/nord.json', import.meta.url), 'utf8'))
    const repo = join(tempGarage(), 'my-themes')
    mkdirSync(join(repo, 'themes'), { recursive: true })
    writeFileSync(join(repo, 'themes', 'nord.json'), JSON.stringify(nord))
    writeFileSync(join(repo, 'package.json'), '{}')
    t.handle({ type: 'market.installLocal', path: repo })
    expect(t.replies.at(-1)).toEqual({ type: 'market.localInstalled', path: repo, kind: 'theme', ids: ['nord'] })
    expect(t.core.themes()).toEqual([nord])
    expect(t.messages).toContainEqual({ type: 'themes.updated', themes: [nord] })
    expect(t.core.installed()[0]).toMatchObject({ kind: 'theme', id: 'nord', source: 'local', path: repo })
  })

  it('says why a folder could not be installed', () => {
    const t = start()
    const empty = tempGarage()
    const bad = join(tempGarage(), 'bad-theme')
    mkdirSync(bad)
    writeFileSync(join(bad, 'x.json'), JSON.stringify({ id: 'x', css: 'body{}' }))
    const broken = join(tempGarage(), 'broken-extension')
    mkdirSync(broken)
    writeFileSync(join(broken, 'manifest.json'), '{')
    const home = join(tempGarage(), 'home-extension')
    mkdirSync(home)
    writeFileSync(join(home, 'manifest.json'), JSON.stringify(manifestOf('home')))
    const cases: [string, string | RegExp][] = [
      ['relative/path', 'Pick a folder, or type its full path'],
      [join(empty, 'missing'), `${join(empty, 'missing')} isn't a folder`],
      [empty, `${empty} has no manifest.json (an extension) or <id>.json theme files`],
      [bad, /^No theme in .* passed the check\. .*x\.json: The theme has an unknown field "css"$/],
      [broken, /manifest\.json is broken/],
      [home, 'A built-in extension is already called "home"'],
    ]
    for (const [path, error] of cases) {
      t.handle({ type: 'market.installLocal', path })
      const reply = t.replies.at(-1)
      expect(reply?.type, path).toBe('market.localFailed')
      if (reply?.type === 'market.localFailed') expect(reply.error, path).toMatch(error)
    }
    expect(existsSync(communityDir(t.garage))).toBe(false)
  })
})

describe('a restartable core (npm run dev)', () => {
  it('closes the running core, then starts a new one that the next close reaches', async () => {
    const closed: number[] = []
    let started = 0
    let restartOf: (() => void) | undefined
    const start = async (restart: () => void) => {
      const n = ++started
      restartOf = restart
      return { close: async () => void closed.push(n) } as unknown as Awaited<ReturnType<Parameters<typeof runRestartable>[0]>>
    }
    const run = await runRestartable(start)
    expect(started).toBe(1)
    restartOf!()
    restartOf!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(closed).toEqual([1])
    expect(started).toBe(2)
    await run.close()
    expect(closed).toEqual([1, 2])
  })
})

describe('importing a community extension again', () => {
  it('reads main.mjs from disk each time, so a restart in the same process runs an update', async () => {
    const garage = tempGarage()
    const dir = install(garage, 'again', source('again', ", description: 'one'"))
    const first = await load(garage, () => true)
    writeFileSync(join(dir, 'main.mjs'), source('again', ", description: 'two'").replace("description: 'Does a thing.', ", ''))
    const later = Date.now() / 1000 + 5
    utimesSync(join(dir, 'main.mjs'), later, later)
    // As the user turning the new files on would.
    rmSync(approvalsFile(garage))
    const second = await load(garage, () => true)
    expect(first[0]!.extension?.description).toBe('one')
    expect(second[0]!.extension?.description).toBe('two')
  })
})

describe('reviewed versions', () => {
  it('approves extensions already on the first time, then runs only those exact files', async () => {
    const garage = tempGarage()
    const dir = install(garage, 'pinned', source('pinned', ", description: 'reviewed'"))
    install(garage, 'idle')
    const first = await load(garage, (id) => id === 'pinned')
    expect(first.find((c) => c.manifest.id === 'pinned')!.extension?.description).toBe('reviewed')
    const approvals = JSON.parse(readFileSync(approvalsFile(garage), 'utf8'))
    expect(Object.keys(approvals)).toEqual(['pinned'])
    expect(approvals.pinned).toMatchObject({ version: '1.0.0', carriedOver: true, sha256: { 'main.mjs': expect.stringMatching(/^[0-9a-f]{64}$/) } })

    // Edited by hand (or swapped by anything else): not imported, and says why.
    writeFileSync(join(dir, 'main.mjs'), source('pinned', ", description: 'swapped'"))
    const later = Date.now() / 1000 + 5
    utimesSync(join(dir, 'main.mjs'), later, later)
    const second = await load(garage, () => true)
    expect(second.find((c) => c.manifest.id === 'pinned')).toMatchObject({ held: 'its files changed since you turned on 1.0.0' })
    expect(second.find((c) => c.manifest.id === 'pinned')!.extension).toBeUndefined()
    // One the user never turned on isn't approved by the first run any more.
    expect(second.find((c) => c.manifest.id === 'idle')).toMatchObject({ held: 'it was never turned on in this Kothar' })
  })

  it('turns a held extension off at startup and approves it when the user turns it on again', async () => {
    const garage = tempGarage()
    const dir = install(garage, 'pinned')
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { pinned: { enabled: true } } }))
    await load(garage, (id) => savedOn(garage, id))
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifestOf('pinned', { version: '1.2.0', uses: ['commands', 'run'] })))
    const adapter = createFakeAdapter([], 0)
    const core = openCore({
      garage,
      adapters: [adapter],
      defaultEngine: adapter.id,
      machine: sandboxingMachine,
      extensions: [],
      community: await load(garage, (id) => savedOn(garage, id)),
      marketplaceUrl: CATALOG_URL,
    })
    cores.push(core)
    expect(core.extensions().find((m) => m.id === 'pinned')).toMatchObject({
      enabled: false,
      community: { version: '1.2.0', held: 'it changed from 1.0.0, which you turned on, to 1.2.0', approved: { version: '1.0.0', uses: ['commands'] } },
    })
    expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).extensions.pinned.enabled).toBe(false)
    core.handle({ type: 'extension.setEnabled', extensionId: 'pinned', enabled: true }, () => {})
    const info = core.extensions().find((m) => m.id === 'pinned')!
    expect(info.enabled).toBe(true)
    expect(info.community).not.toHaveProperty('held')
    expect(info.community?.approved).toEqual({ version: '1.2.0', uses: ['run', 'commands'], tag: 'v1' })
    const next = await load(garage, (id) => savedOn(garage, id))
    expect(next[0]!.extension?.id).toBe('pinned')
  })

  it('forgets the approval on uninstall, so installing it again starts off and unapproved', async () => {
    const garage = tempGarage()
    install(garage, 'gone')
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { gone: { enabled: true } } }))
    const adapter = createFakeAdapter([], 0)
    const core = openCore({
      garage,
      adapters: [adapter],
      defaultEngine: adapter.id,
      machine: sandboxingMachine,
      extensions: [],
      community: await load(garage, (id) => savedOn(garage, id)),
      marketplaceUrl: CATALOG_URL,
    })
    cores.push(core)
    core.handle({ type: 'market.uninstall', kind: 'extension', id: 'gone' }, () => {})
    expect(JSON.parse(readFileSync(approvalsFile(garage), 'utf8'))).toEqual({})
    expect(readFileSync(historyFile(garage), 'utf8')).toContain('"event":"uninstalled"')
    install(garage, 'gone')
    const again = await load(garage, () => true)
    expect(again[0]).toMatchObject({ held: 'it was never turned on in this Kothar' })
  })

  it('carries over extensions that are on while the Community extensions switch is off', async () => {
    const garage = tempGarage()
    install(garage, 'kept')
    install(garage, 'idle')
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: false, extensions: { kept: { enabled: true } } }))
    // The first launch after the upgrade, with community extensions off: nothing runs, but the user's choice is kept.
    const first = await loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id))
    expect(first.every((c) => !c.extension && !c.held)).toBe(true)
    expect(Object.keys(JSON.parse(readFileSync(approvalsFile(garage), 'utf8')))).toEqual(['kept'])
    // Turned on again later: it runs instead of being held.
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { kept: { enabled: true } } }))
    const next = await loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id))
    expect(next.find((c) => c.manifest.id === 'kept')!.extension?.id).toBe('kept')
    expect(next.find((c) => c.manifest.id === 'kept')).not.toHaveProperty('held')
  })

  it('stamps approvals and history with the clock it is given', async () => {
    const garage = tempGarage()
    install(garage, 'timed')
    const at = new Date('2030-01-02T03:04:05.000Z')
    await loadCommunityExtensions(garage, () => true, () => true, { now: () => at })
    expect(JSON.parse(readFileSync(approvalsFile(garage), 'utf8')).timed.approvedAt).toBe(at.toISOString())
    const history = readFileSync(historyFile(garage), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(history.find((entry) => entry.event === 'approved')).toMatchObject({ id: 'timed', at: at.toISOString() })
  })

  describe('when the list of what was turned on is damaged', () => {
    const DAMAGED = 'the list of extensions you turned on was damaged'
    const asides = (garage: string) => readdirSync(communityDir(garage)).filter((name) => name.startsWith('approvals.json.damaged-'))
    // Every extension on, as saved in settings; each start reads the garage as the app does.
    const garageWith = (...ids: string[]) => {
      const garage = tempGarage()
      for (const id of ids) install(garage, id)
      writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: Object.fromEntries(ids.map((id) => [id, { enabled: true }])) }))
      return garage
    }
    const start = (garage: string) =>
      loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id))
    const open = async (garage: string) => {
      const adapter = createFakeAdapter([], 0)
      const core = openCore({
        garage,
        adapters: [adapter],
        defaultEngine: adapter.id,
        machine: sandboxingMachine,
        extensions: [],
        community: await start(garage),
        marketplaceUrl: CATALOG_URL,
      })
      cores.push(core)
      const turnOn = (extensionId: string) => {
        const replies: CoreMessage[] = []
        core.handle({ type: 'extension.setEnabled', extensionId, enabled: true }, (reply) => replies.push(reply))
        return replies
      }
      return { core, turnOn, info: (id: string) => core.extensions().find((m) => m.id === id)! }
    }
    const savedIds = (garage: string) => Object.keys(JSON.parse(readFileSync(approvalsFile(garage), 'utf8')))

    it.each([['cut off', '{ "pinned": { "vers'], ['empty', ''], ['a list, not an object', '[]']])('%s: moved aside, and approves nothing on this start or any later one', async (_, text) => {
      const garage = garageWith('pinned')
      writeFileSync(approvalsFile(garage), text)
      // Kothar stops right after each load, before anything writes a new list.
      for (let n = 0; n < 3; n++) {
        const [loaded] = await start(garage)
        expect(loaded).toMatchObject({ held: DAMAGED })
        expect(loaded!.extension).toBeUndefined()
        expect(existsSync(approvalsFile(garage))).toBe(false)
      }
      expect(asides(garage)).toHaveLength(1)
      expect(readFileSync(join(communityDir(garage), asides(garage)[0]!), 'utf8')).toBe(text)
      expect(existsSync(historyFile(garage)) && readFileSync(historyFile(garage), 'utf8').includes('"approved"')).toBe(false)
    })

    it('keeps the whole entries, and one that is missing something approves nothing', async () => {
      const garage = garageWith('broken', 'pinned')
      await start(garage)
      const saved = JSON.parse(readFileSync(approvalsFile(garage), 'utf8'))
      const damaged = JSON.stringify({ ...saved, broken: { ...saved.broken, uses: undefined } })
      writeFileSync(approvalsFile(garage), damaged)
      for (let n = 0; n < 2; n++) {
        const [broken, pinned] = await start(garage)
        expect(broken).toMatchObject({ held: DAMAGED })
        expect(pinned!.extension?.id).toBe('pinned')
      }
      expect(savedIds(garage)).toEqual(['pinned'])
      expect(readFileSync(join(communityDir(garage), asides(garage)[0]!), 'utf8')).toBe(damaged)
    })

    it('approves nothing when Kothar died after moving the old list aside and before writing the whole entries', async () => {
      const garage = garageWith('broken', 'pinned')
      await start(garage)
      renameSync(approvalsFile(garage), `${approvalsFile(garage)}.damaged-2026-12-26T00-00-00-000Z`)
      expect(await start(garage)).toMatchObject([{ held: DAMAGED }, { held: DAMAGED }])
      expect(existsSync(approvalsFile(garage))).toBe(false)
    })

    it('says so on each one, turned off, and turning one on again starts a new list with only that one', async () => {
      const garage = garageWith('one', 'two')
      await start(garage)
      writeFileSync(approvalsFile(garage), '{ not json')
      const t = await open(garage)
      expect(t.info('one')).toMatchObject({ enabled: false, community: { held: DAMAGED } })
      expect(t.info('two')).toMatchObject({ enabled: false, community: { held: DAMAGED } })
      expect(t.turnOn('one')).toEqual([])
      expect(savedIds(garage)).toEqual(['one'])
      const next = await start(garage)
      expect(next.map((c) => c.extension?.id)).toEqual(['one', undefined])
    })

    it.skipIf(process.getuid?.() === 0)('that can’t be read just now is left alone, and turning one on fails in plain words', async () => {
      const garage = garageWith('on', 'off')
      await start(garage)
      writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { on: { enabled: true } } }))
      const was = readFileSync(approvalsFile(garage), 'utf8')
      chmodSync(approvalsFile(garage), 0)
      const t = await open(garage)
      // Not started, but still the user's choice: its switch stays on.
      expect(t.info('on')).toMatchObject({ enabled: true, loadError: expect.stringContaining("can't read its list of the extensions you turned on") })
      expect(() => t.turnOn('off')).toThrow("can't read its list of the extensions you turned on just now, so it couldn't turn on Extension off")
      expect(t.info('off').enabled).toBe(false)
      chmodSync(approvalsFile(garage), 0o600)
      expect(readFileSync(approvalsFile(garage), 'utf8')).toBe(was)
      expect(asides(garage)).toEqual([])
      // Readable again: the next start runs what was on.
      expect((await start(garage)).find((c) => c.manifest.id === 'on')!.extension?.id).toBe('on')
    })

    it('that is a link to a disk that’s gone approves nothing', async () => {
      const garage = garageWith('pinned')
      symlinkSync(join(garage, 'gone', 'approvals.json'), approvalsFile(garage))
      expect((await start(garage))[0]!.extension).toBeUndefined()
      expect(existsSync(historyFile(garage)) && readFileSync(historyFile(garage), 'utf8').includes('"approved"')).toBe(false)
    })
  })
})
