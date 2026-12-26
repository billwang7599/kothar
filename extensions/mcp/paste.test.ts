import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionContext, ExtensionHost, ExtensionRun } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { until } from '@kothar/core/test-wait'
import { BUNDLED } from './catalog.ts'
import { openClients } from './clients.ts'
import { detectAuth } from './detect.ts'
import { ADD_OWN, marketSection } from './market.ts'
import { MASKED_LINE_CASES } from '@kothar/core/masked-line-cases'
import { maskedArgs, maskedParts } from './masking.ts'
import { nameOfPackage, parsePaste, placeholder, serverFromDraft, words } from './paste.ts'
import { openRuntimes, runtimeOf, type Runtimes } from './runtime.ts'
import { pageAction } from './settings-actions.ts'
import { renderPage, type PageDeps, type PageState } from './settings-view.ts'
import { openStore } from './store.ts'

const FAKE = fileURLToPath(new URL('./fixtures/fake-server.mjs', import.meta.url))
const now = new Date('2026-11-30T00:00:00.000Z')
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('the paste box reads', () => {
  it('an address, as a remote server named from its host; /sse as SSE', () => {
    expect(parsePaste('https://mcp.linear.app/mcp')).toEqual([{ name: 'Linear', transport: 'http', url: 'https://mcp.linear.app/mcp', env: {}, headers: {} }])
    expect(parsePaste('  https://mcp.example.com/sse \n')[0]).toMatchObject({ name: 'Example', transport: 'sse' })
    expect(parsePaste('http://localhost:3000/mcp')[0]).toMatchObject({ name: 'Localhost', transport: 'http' })
  })

  it('a README snippet in each shape', () => {
    const full = parsePaste('{"mcpServers": {"memory": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"]}}}')
    expect(full).toEqual([{ name: 'memory', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], env: {}, headers: {} }])
    const bare = parsePaste('{"linear": {"url": "https://mcp.linear.app/mcp", "headers": {"X-Team": "a"}}}')
    expect(bare).toEqual([{ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', env: {}, headers: { 'X-Team': 'a' } }])
    expect(parsePaste('{"command": "uvx", "args": ["mcp-server-fetch"], "env": {"A": "1"}}')).toEqual([
      { name: 'fetch', transport: 'stdio', command: 'uvx', args: ['mcp-server-fetch'], env: { A: '1' }, headers: {} },
    ])
    expect(parsePaste('{"url": "https://x.dev/sse"}')[0]).toMatchObject({ name: 'X', transport: 'sse' })
    expect(parsePaste('{"type": "sse", "url": "https://x.dev/events"}')[0]).toMatchObject({ transport: 'sse' })
    expect(parsePaste('{"serverUrl": "https://mcp.notion.com/mcp"}')[0]).toMatchObject({ name: 'Notion', transport: 'http' })
    // A fragment, with a trailing comma, as READMEs often show it.
    expect(parsePaste('"memory": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"],},')[0]).toMatchObject({ name: 'memory' })
    // VS Code's shape, and "command" as one line.
    expect(parsePaste('{"servers": {"gh": {"command": "npx -y @github/mcp"}}}')[0]).toMatchObject({ name: 'gh', command: 'npx', args: ['-y', '@github/mcp'] })
  })

  it('several servers in one paste', () => {
    const snippet = parsePaste(
      JSON.stringify({ mcpServers: { a: { command: 'npx', args: ['-y', 'a-mcp'] }, b: { url: 'https://b.dev/mcp' }, c: { command: 'uvx', args: ['c'] } } }),
    )
    expect(snippet.map((d) => [d.name, d.transport])).toEqual([['a', 'stdio'], ['b', 'http'], ['c', 'stdio']])
    const lines = parsePaste('https://mcp.linear.app/mcp\nnpx -y @modelcontextprotocol/server-memory\n# a comment\n')
    expect(lines.map((d) => d.name)).toEqual(['Linear', 'memory'])
  })

  it('each kind of command', () => {
    expect(parsePaste('npx -y @modelcontextprotocol/server-memory')[0]).toMatchObject({ name: 'memory', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] })
    expect(parsePaste('npx -y @upstash/context7-mcp@latest')[0]!.name).toBe('context7')
    expect(parsePaste('uvx mcp-server-fetch')[0]).toMatchObject({ name: 'fetch', command: 'uvx' })
    const docker = parsePaste('docker run -i --rm -e GITHUB_PERSONAL_ACCESS_TOKEN ghcr.io/github/github-mcp-server')[0]!
    expect(docker).toMatchObject({ name: 'github', command: 'docker', env: { GITHUB_PERSONAL_ACCESS_TOKEN: '' } })
    expect(parsePaste('$ BRAVE_API_KEY=abc123 npx -y @brave/brave-search-mcp-server')[0]).toMatchObject({ name: 'brave-search', env: { BRAVE_API_KEY: 'abc123' } })
    expect(parsePaste(`"${process.execPath}" "${FAKE}"`)[0]).toMatchObject({ command: process.execPath, args: [FAKE], name: 'fake' })
    expect(parsePaste('npx -y \\\n  some-mcp')[0]).toMatchObject({ name: 'some', args: ['-y', 'some-mcp'] })
    // claude mcp add lines, both kinds.
    expect(parsePaste('claude mcp add --transport http linear https://mcp.linear.app/mcp')[0]).toMatchObject({ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp' })
    expect(parsePaste('claude mcp add memory -e A=1 -- npx -y @modelcontextprotocol/server-memory')[0]).toMatchObject({ name: 'memory', command: 'npx', env: { A: '1' } })
    expect(words(`a 'b c' "d \\"e\\""`)).toEqual(['a', 'b c', 'd "e"'])
    expect(nameOfPackage('mcp-server-time')).toBe('time')
  })

  it('junk, with what it expected', () => {
    expect(() => parsePaste('')).toThrow('Paste an https address')
    expect(() => parsePaste('hello world')).toThrow(`doesn't know how to run "hello"`)
    expect(() => parsePaste('{"mcpServers": {')).toThrow("doesn't read")
    expect(() => parsePaste('{"a": 1}')).toThrow('No server in that JSON')
    expect(() => parsePaste('{"x": {"args": []}}')).toThrow('No server in that JSON')
    expect(() => parsePaste('https://exa mple.com')).toThrow('has a space')
    expect(() => parsePaste('ftp://x.dev')).toThrow(`doesn't know how to run`)
    expect(() => parsePaste('npx "unclosed')).toThrow('never closed')
  })

  it('keeps secret-looking values for the secrets file, and placeholders unset', () => {
    const [local] = parsePaste('{"gh": {"command": "npx", "args": ["x"], "env": {"GITHUB_TOKEN": "ghp_123456789", "LOG_LEVEL": "info", "API_KEY": "<your-key>"}}}')
    const made = serverFromDraft(local!, [], now)
    expect(made.server).toMatchObject({ id: 'gh', env: { LOG_LEVEL: 'info' }, secretEnv: ['GITHUB_TOKEN', 'API_KEY'], auth: 'token', enabled: false, publisher: 'You', official: false })
    expect(made.secrets).toEqual({ env: { GITHUB_TOKEN: 'ghp_123456789' } })
    expect(made.unset).toEqual(['API_KEY'])
    const [remote] = parsePaste('{"x": {"url": "https://x.dev/mcp", "headers": {"Authorization": "Bearer abc12345", "X-Region": "eu"}}}')
    const madeRemote = serverFromDraft(remote!, ['x'], now)
    expect(madeRemote.server).toMatchObject({ id: 'x-2', headers: { 'X-Region': 'eu' }, secretHeaders: ['Authorization'] })
    expect(madeRemote.secrets).toEqual({ headers: { Authorization: 'Bearer abc12345' } })
    expect(['${API_KEY}', 'YOUR_API_KEY', 'xxxx', 'Bearer <token>', 'paste-here'].every(placeholder)).toBe(true)
    expect(placeholder('sk-live-123')).toBe(false)
  })
})

// A local server for sign-in detection: answers each request as the test says.
async function fakeHttp(handle: (req: IncomingMessage, res: ServerResponse) => void) {
  const http = createServer(handle)
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => http.close(() => resolve())))
  return `http://127.0.0.1:${(http.address() as { port: number }).port}`
}

describe('sign-in detection', () => {
  it('finds OAuth from a 401 pointing at resource metadata', async () => {
    const base = await fakeHttp((req, res) => {
      res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="http://${req.headers.host}/.well-known/oauth-protected-resource"` }).end()
    })
    expect(await detectAuth(`${base}/mcp`, 'http')).toEqual({ kind: 'oauth' })
  })

  it('finds OAuth from well-known metadata when the 401 names none', async () => {
    const base = await fakeHttp((req, res) => {
      if (req.url === '/.well-known/oauth-protected-resource/mcp') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ authorization_servers: ['https://auth.x'] }))
      res.writeHead(401).end()
    })
    expect(await detectAuth(`${base}/mcp`, 'http')).toEqual({ kind: 'oauth' })
  })

  it('says token for a bare 401, none for a server that answers, and why it can’t connect', async () => {
    const bare = await fakeHttp((_req, res) => void res.writeHead(401).end())
    expect(await detectAuth(`${bare}/mcp`, 'http')).toEqual({ kind: 'token' })
    const open = await fakeHttp((_req, res) => void res.writeHead(200, { 'content-type': 'application/json' }).end('{}'))
    expect(await detectAuth(`${open}/mcp`, 'http')).toEqual({ kind: 'none' })
    const sse = await fakeHttp((req, res) => void res.writeHead(req.method === 'GET' ? 200 : 405, { 'content-type': 'text/event-stream' }).end())
    expect(await detectAuth(`${sse}/sse`, 'sse')).toEqual({ kind: 'none' })
    const missing = await fakeHttp((_req, res) => void res.writeHead(404).end())
    expect(await detectAuth(`${missing}/mcp`, 'http')).toEqual({ kind: 'unreachable', reason: 'Nothing answers at that address (HTTP 404)' })
    const closed = await fakeHttp(() => {})
    const port = new URL(closed).port
    await cleanups.pop()!()
    expect(await detectAuth(`http://127.0.0.1:${port}/mcp`, 'http')).toEqual({ kind: 'unreachable', reason: 'Nothing is listening at that address' })
  })
})

// A fake Machine for the runtime check: which commands exist, and what installing does.
function fakeRun(present: Set<string>, install: { code: number; adds?: string; out?: string } = { code: 0 }) {
  const calls: string[] = []
  const run: ExtensionRun = async (_shell, args, options) => {
    const [, line, , ...rest] = args
    calls.push(`${line} ${rest.join(' ')}`.trim())
    if (line === 'command -v "$1"') return { code: present.has(rest[0]!) ? 0 : 1, stdout: '', stderr: '' }
    if (line!.startsWith('brew install')) {
      options?.onStdout?.('==> Downloading node\n==> Pouring node\n')
      if (install.code === 0 && install.adds) present.add(install.adds)
      return { code: install.code, stdout: install.out ?? '', stderr: '' }
    }
    return { code: 1, stdout: '', stderr: 'unexpected' }
  }
  return { run, calls }
}

const local = (command: string) => ({ id: 'x', name: 'X', enabled: false, transport: 'stdio' as const, command, args: [], approval: 'ask' as const, spaces: 'all' as const, addedAt: '' })

describe('runtime check', () => {
  const runtimes = (run: ExtensionRun) => {
    let changes = 0
    const r = openRuntimes({ run: () => run, shell: '/bin/zsh', dir: () => tmpdir(), now: () => 1, changed: () => void changes++ })
    return { r, changes: () => changes }
  }

  it('finds a present runtime and says what a missing one is', async () => {
    const { run, calls } = fakeRun(new Set(['npx', 'brew']))
    const { r } = runtimes(run)
    expect(await r.check(local('npx'))).toEqual({ state: 'present' })
    await r.ensure(local('npx'))
    expect(await r.check(local('uvx'))).toEqual({ state: 'missing' })
    await expect(r.ensure({ ...local('uvx'), name: 'Fetch' })).rejects.toThrow('Fetch needs uv, which isn’t installed')
    await expect(r.ensure(local('/opt/nowhere/server'))).rejects.toThrow('runs /opt/nowhere/server, which isn’t on this Mac')
    expect(calls).toContain('command -v "$1" npx')
    expect(runtimeOf('docker')).toMatchObject({ label: 'Docker', download: expect.stringContaining('docker.com') })
    expect(runtimeOf('docker').install).toBeUndefined()
  })

  it('installs with Homebrew, showing its lines, and finds it after', async () => {
    const present = new Set(['brew'])
    const { run, calls } = fakeRun(present, { code: 0, adds: 'npx' })
    const { r, changes } = runtimes(run)
    await r.check(local('npx'))
    await r.install(local('npx'))
    expect(calls).toContain('brew install node 2>&1')
    expect(r.status(local('npx'))).toEqual({ state: 'present' })
    expect(changes()).toBeGreaterThan(2)
  })

  it('says why an install failed, and stays missing', async () => {
    const { run } = fakeRun(new Set(['brew']), { code: 1, out: 'Error: no bottle for this macOS' })
    const { r } = runtimes(run)
    await r.install(local('npx'))
    expect(r.status(local('npx'))).toEqual({ state: 'missing', error: 'Error: no bottle for this macOS' })
    await expect(r.ensure(local('npx'))).rejects.toThrow('needs Node.js')
  })
})

describe('the Settings page', () => {
  function page(extra: Partial<PageDeps> = {}, runtimes?: Runtimes) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-paste-')))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const store = openStore(dir)
    const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: () => {}, idleMs: () => 60_000, ...(runtimes && { beforeLocalStart: (s) => runtimes.ensure(s) }) })
    cleanups.push(() => clients.stopAll())
    const host = { now: () => now, refresh: () => {}, chats: () => [] } as unknown as ExtensionHost
    const state: PageState = {}
    const deps: PageDeps = { store, clients, catalog: () => BUNDLED, host, ...(runtimes && { runtimes }), ...extra }
    const view = () => JSON.stringify(renderPage(state, deps))
    const act = (name: string, value?: unknown) => pageAction({ name, ...(value !== undefined && { value: value as never }) }, state, deps)
    // The Tools tab's Add your own server pane, where a paste is read and added.
    const tools = marketSection(() => deps)
    const context = { host, values: {} } as ExtensionContext
    const own = {
      view: async () => JSON.stringify(await tools.render(ADD_OWN, context)),
      act: (name: string, value?: unknown) => tools.onAction!({ name, ...(value !== undefined && { value: value as never }) }, ADD_OWN, context),
    }
    return { store, clients, state, view, act, own }
  }

  it('reads a paste into a preview in the Tools tab, edits its details, and adds it off, connected', async () => {
    const p = page()
    expect(p.view()).not.toContain('"label":"Check"')
    expect(await p.own.view()).toContain('"label":"Check"')
    await p.own.act('pastePreview', { text: 'nonsense here' })
    expect(await p.own.view()).toContain(`doesn't know how to run`)
    await p.own.act('pastePreview', { text: `"${process.execPath}" "${FAKE}"` })
    expect(await p.own.view()).toContain('"label":"fake","detail":"runs node"')
    expect(await p.own.view()).toContain('Edit details')
    await p.own.act('pasteDetails', { name: 'My fake', env: 'FAKE_TOKEN=tok-1234567\nMODE=dev' })
    expect(await p.own.view()).toContain('1 key kept secret')
    await p.own.act('pasteAdd')
    const server = p.store.servers()[0]!
    expect(server).toMatchObject({ name: 'My fake', enabled: false, env: { MODE: 'dev' }, secretEnv: ['FAKE_TOKEN'] })
    expect(p.store.secrets(server.id).env).toEqual({ FAKE_TOKEN: 'tok-1234567' })
    // The box starts over, with the new server's card under it; Settings lists it.
    expect(await p.own.view()).not.toContain('Edit details')
    expect(await p.own.view()).not.toContain('tok-1234567')
    expect(p.view()).toContain('"label":"My fake"')
    expect(p.view()).not.toContain('tok-1234567')
    await p.act('test', server.id)
    expect(p.state.message).toMatchObject({ tone: 'success', text: expect.stringContaining('5 tools') })
  })

  it('adds several servers from one snippet, and marks one already added', async () => {
    const p = page({ detect: async () => ({ kind: 'oauth' }) })
    await p.own.act('pastePreview', { text: JSON.stringify({ mcpServers: { a: { url: 'https://a.dev/mcp' }, b: { url: 'https://b.dev/mcp' } } }) })
    expect(await p.own.view()).toContain('Add 2 servers')
    await p.own.act('pasteAdd')
    expect(p.store.servers().map((s) => [s.id, s.auth])).toEqual([['a', 'oauth'], ['b', 'oauth']])
    await p.own.act('pastePreview', { text: 'https://a.dev/mcp' })
    expect(await p.own.view()).toContain('Same as a')
  })

  it('gives an own remote server Sign in when it wants one, a token field when it wants a token', async () => {
    const signIns: string[] = []
    const oauth: PageDeps['oauth'] = { signIn: async (s) => (signIns.push(s.id), { url: 'https://auth', done: new Promise(() => {}), cancel: () => {} }), signOut: () => {}, signingIn: () => undefined, signedIn: () => false }
    const answers = { 'https://o.dev/mcp': 'oauth', 'https://t.dev/mcp': 'token', 'https://gone.dev/mcp': 'unreachable' } as const
    const p = page({ oauth, detect: async (s) => (answers[s.url as keyof typeof answers] === 'unreachable' ? { kind: 'unreachable', reason: 'No server has that name' } : { kind: answers[s.url as keyof typeof answers] as 'oauth' }) })
    await p.act('pastePreview', { text: 'https://o.dev/mcp' })
    await p.act('pasteAdd')
    // The card's notice offers Sign in, so the message only says it was added.
    expect(p.state.message?.text).toBe('Added. It stays off until you turn it on.')
    expect(p.view()).toContain('"description":"Needs sign-in","selected":true,"action":{"name":"close","value":"o"},"button":{"label":"Sign in"')
    expect(p.view()).toContain('"type":"notice","tone":"warning","text":"Sign in to use it"')
    await p.act('signin', 'o')
    expect(signIns).toEqual(['o'])
    await p.act('pastePreview', { text: 'https://t.dev/mcp' })
    await p.act('pasteAdd')
    expect(p.store.server('t')).toMatchObject({ auth: 'token', secretHeaders: ['Authorization'] })
    expect(p.view()).toContain('"name":"Authorization"')
    await p.act('secrets:t', { Authorization: 'abc-123456' })
    expect(p.store.secrets('t').headers).toEqual({ Authorization: 'Bearer abc-123456' })
    await p.act('pastePreview', { text: 'https://gone.dev/mcp' })
    await p.act('pasteAdd')
    expect(p.state.message).toMatchObject({ tone: 'error', text: 'Added. Can’t connect: No server has that name.' })
  })

  it('says Needs Node.js on a local server without it, won’t turn it on or start it, and installs it', async () => {
    const present = new Set(['brew'])
    const { run } = fakeRun(present, { code: 0, adds: 'npx' })
    const runtimes = openRuntimes({ run: () => run, shell: '/bin/zsh', dir: () => tmpdir(), now: () => 1, changed: () => {} })
    const p = page({}, runtimes)
    await p.act('pick', 'memory')
    await p.act('add', {})
    expect(p.state.message?.text).toContain('It needs Node.js, which isn’t on this Mac')
    expect(p.view()).toContain('"description":"Needs Node.js"')
    expect(p.view()).toContain('"label":"Install Node.js"')
    await p.act('every', { server: 'memory', on: true })
    await p.act('trust', 'memory')
    expect(p.store.server('memory')!.enabled).toBe(false)
    expect(p.state.message?.text).toContain('It needs Node.js first')
    await p.act('test', 'memory')
    expect(p.state.message).toMatchObject({ tone: 'error', text: expect.stringContaining('Memory needs Node.js') })
    await p.act('install', 'memory')
    await until(() => runtimes.status(p.store.server('memory')!)?.state === 'present')
    expect(runtimes.status(p.store.server('memory')!)).toEqual({ state: 'present' })
    expect(p.view()).not.toContain('Needs Node.js')
  })
})

// The same table the core's copy (Import from your setup) runs, so the two can't drift apart.
// The quickest of three runs of the same work, in ms: a busy machine (CI, other suites) slows one run, not the code.
const bestOfThree = (work: () => void) =>
  Math.min(
    ...[0, 1, 2].map(() => {
      const started = performance.now()
      work()
      return performance.now() - started
    }),
  )

// How many times longer `work` takes on input four times as long, each length at its best of five, taken in turn: about
// 4 when time grows with the length, 16 when it grows with its square. A ratio, so a slow machine gets the same answer.
const growthOver4x = (work: (repeats: number) => void) => {
  const timed = (repeats: number) => {
    const started = performance.now()
    work(repeats)
    return performance.now() - started
  }
  const rounds = [0, 1, 2, 3, 4].map(() => ({ short: timed(5_000), long: timed(20_000) }))
  return Math.min(...rounds.map((r) => r.long)) / Math.min(...rounds.map((r) => r.short))
}

describe('a server’s line as the tab and the paste preview show it', () => {
  it.each(MASKED_LINE_CASES)('%j shows as %s', (parts, shown) => {
    expect(maskedParts(parts)).toBe(shown)
  })
  it('masks each argument on its own, for the Activity’s quoted line', () => {
    expect(maskedArgs(['server', '--password', 'two words', 'ghp_abcdefghijkl1234'])).toEqual(['server', '--password', '•••', '•••'])
  })
  it('stays fast on a very long argument', () => {
    const long = ['key', 'a', '-', '=', ':', '@', '/', '://'].map((piece) => piece.repeat(20_000))
    expect(bestOfThree(() => long.forEach((arg) => maskedParts(['server', '--header', arg, `--${arg}`, arg, `https://${arg}?${arg}`])))).toBeLessThan(500)
  })
  it('stays fast on a very long whole-command argument (spaces, quotes, flags, @, =, ;)', () => {
    const pieces = [' ', '" ', "' ", ' "a b', ' --token ', ' -H ', ' a=b', ' @', ';token=', '?pwd=', '"k":"']
    const mask = (repeats: number) => pieces.map((piece) => piece.repeat(repeats)).forEach((arg) => maskedParts(['sh', '-c', arg, arg]))
    expect(growthOver4x(mask)).toBeLessThan(10)
  })
})
