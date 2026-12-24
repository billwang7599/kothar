import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { missingCommand } from './machine.ts'
import type { Machine } from './shared.ts'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HTTPS_ADMIN_URL,
  PUBLISHED_FILE,
  publishedPorts,
  retireOldEntries,
  savePublishedPorts,
  MAC_APP_CLI,
  OPERATOR_COMMAND,
  parseServe,
  parseStatus,
  publishCore,
  publishedCore,
  tailscaleState,
  unpublishCore,
  type TailscaleOptions,
} from './tailscale.ts'

const NAME = 'box.tail1234.ts.net'
const CORE = 4317
const KOTHAR = `http://127.0.0.1:${CORE}`

type Call = { command: string; args: string[]; timeoutMs?: number; signal?: AbortSignal }
type Reply = { code: number | null; stdout?: string; stderr?: string } | 'hang'
type Config = {
  TCP?: Record<string, Record<string, unknown>>
  Web?: Record<string, { Handlers: Record<string, Record<string, unknown>> }>
  AllowFunnel?: Record<string, boolean>
  Foreground?: Record<string, Config>
}

const running = (extra: Record<string, unknown> = {}) => ({
  BackendState: 'Running',
  Self: { DNSName: `${NAME}.`, CapMap: { https: null, 'funnel-ports?ports=443': null } },
  ...extra,
})

// Every call in this file, so one test can check none of them ever asked Tailscale to change anything it shouldn't.
const everyCall: Call[] = []

/** A pretend `tailscale` on a pretend computer: status from `status`, and a Serve config that `serve` really changes. */
function fakeTailscale(
  setup: {
    status?: unknown
    config?: Config | null
    installed?: string[]
    reply?: (args: string[]) => Reply | undefined
    // Serve exits 0 but doesn't publish (HTTPS off on an older CLI), printing this.
    servePrints?: string
    // Serve changes the config, then answers this instead of exit 0: it hangs past the time limit, or fails.
    serveThen?: Reply
  } = {},
) {
  const installed = setup.installed ?? ['tailscale']
  let config: Config | null = setup.config === undefined ? {} : setup.config
  const calls: Call[] = []
  const run: Machine['run'] = async (command, args, options) => {
    const call = { command, args, timeoutMs: options.timeoutMs, signal: options.signal }
    calls.push(call)
    everyCall.push(call)
    if (!installed.includes(command)) return { code: null, stdout: '', stderr: missingCommand(command) }
    const scripted = setup.reply?.(args)
    if (scripted === 'hang') {
      // Waits like serve does for a person to turn HTTPS on, until it's stopped.
      return new Promise((resolve) => {
        options.onStdout?.(setup.servePrints ?? '')
        options.signal?.addEventListener('abort', () => resolve({ code: null, stdout: '', stderr: 'tskey-auth-kHANG' }))
      })
    }
    if (scripted) return { stdout: '', stderr: '', ...scripted }
    if (args[0] === 'status') return { code: 0, stdout: JSON.stringify(setup.status ?? running()), stderr: '' }
    if (args[1] === 'status') return { code: 0, stdout: JSON.stringify(config), stderr: '' }
    if (setup.servePrints !== undefined) return { code: 0, stdout: setup.servePrints, stderr: '' }
    config ??= {}
    const port = /^--https=(\d+)$/.exec(args.find((arg) => arg.startsWith('--https=')) ?? '')?.[1]
    if (!port) return { code: 1, stdout: '', stderr: 'bad args' }
    const key = `${NAME}:${port}`
    if (args.at(-1) === 'off') {
      const web = config.Web?.[key]
      delete web?.Handlers['/']
      if (web && Object.keys(web.Handlers).length === 0) {
        delete config.Web![key]
        delete config.TCP?.[port]
        delete config.AllowFunnel?.[key]
      }
      return { code: 0, stdout: '', stderr: '' }
    }
    config.TCP = { ...config.TCP, [port]: { HTTPS: true } }
    config.Web = { ...config.Web, [key]: { Handlers: { ...config.Web?.[key]?.Handlers, '/': { Proxy: args.at(-1) } } } }
    if (setup.serveThen === 'hang') {
      return new Promise((resolve) => options.signal?.addEventListener('abort', () => resolve({ code: null, stdout: '', stderr: '' })))
    }
    if (setup.serveThen) return { stdout: '', stderr: '', ...setup.serveThen }
    return { code: 0, stdout: `Available within your tailnet:\n\nhttps://${NAME}/\n`, stderr: '' }
  }
  const options: TailscaleOptions = { machine: { run }, cwd: '/home/me', platform: 'linux' }
  return {
    options,
    calls,
    config: () => config,
    // The calls that change Serve (not reading state or config).
    changes: () => calls.filter((call) => call.args[0] === 'serve' && call.args[1] !== 'status').map((call) => call.args),
  }
}

const kotharOn = (port: number, name = NAME, target = KOTHAR): Config => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`${name}:${port}`]: { Handlers: { '/': { Proxy: target } } } },
})

let testsRun = 0
afterEach(() => {
  testsRun++
  vi.restoreAllMocks()
})

describe('tailscaleState', () => {
  it('says missing when no tailscale is installed', async () => {
    const t = fakeTailscale({ installed: [] })
    expect(await tailscaleState(t.options)).toEqual({ state: 'missing' })
  })

  it('finds the CLI inside the Mac app when none is on PATH, and uses it for everything after', async () => {
    const t = fakeTailscale({ installed: [MAC_APP_CLI] })
    const options = { ...t.options, platform: 'darwin' as const }
    expect(await tailscaleState(options)).toEqual({ state: 'running', dnsName: NAME, https: true })
    expect(t.calls.map((call) => call.command)).toEqual(['tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', MAC_APP_CLI])
    const published = await publishCore(options, { corePort: CORE })
    expect(published.ok).toBe(true)
    expect(t.calls.at(-1)!.command).toBe(MAC_APP_CLI)
    expect(t.calls.filter((call) => call.args[0] === 'serve').every((call) => call.command === MAC_APP_CLI)).toBe(true)
  })

  it('on Linux only looks on PATH', async () => {
    const t = fakeTailscale({ installed: [MAC_APP_CLI] })
    expect(await tailscaleState(t.options)).toEqual({ state: 'missing' })
    expect(t.calls.map((call) => call.command)).toEqual(['tailscale'])
  })

  it('reads the status with exact arguments and a time limit', async () => {
    const t = fakeTailscale()
    await tailscaleState(t.options)
    expect(t.calls[0]!.args).toEqual(['status', '--json', '--peers=false'])
    expect(t.calls[0]!.timeoutMs).toBeGreaterThan(0)
    expect(t.calls[0]!.signal).toBeInstanceOf(AbortSignal)
  })

  it("says not running when the daemon can't be reached", async () => {
    const t = fakeTailscale({
      reply: () => ({ code: 1, stderr: 'failed to connect to local Tailscale daemon for /localapi/v0/status; not running?' }),
    })
    expect(await tailscaleState(t.options)).toEqual({ state: 'not-running' })
  })

  it('reads each backend state', () => {
    expect(parseStatus({ BackendState: 'Stopped' })).toEqual({ state: 'not-running' })
    expect(parseStatus({ BackendState: 'Starting' })).toEqual({ state: 'starting' })
    expect(parseStatus({ BackendState: 'NoState' })).toEqual({ state: 'starting' })
    expect(parseStatus({ BackendState: 'NeedsLogin', AuthURL: '' })).toEqual({ state: 'signed-out' })
    expect(parseStatus({ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/1a2b3c4d5e' })).toEqual({
      state: 'signed-out',
      loginUrl: 'https://login.tailscale.com/a/1a2b3c4d5e',
    })
    expect(parseStatus({ BackendState: 'NeedsMachineAuth' })).toEqual({ state: 'signed-out', needsApproval: true })
    expect(parseStatus(running())).toEqual({ state: 'running', dnsName: NAME, https: true })
  })

  it('passes on only a sign-in link of the exact Tailscale shape', () => {
    for (const AuthURL of [
      'https://login.tailscale.com/a/abc?key=tskey-auth-k123',
      'https://evil.example/a/1a2b3c4d5e',
      'http://login.tailscale.com/a/1a2b3c4d5e',
      'https://login.tailscale.com.evil.example/a/1a2b3c4d5e',
      'https://login.tailscale.com/a/1a2b3c4d5e\nhttps://evil.example',
    ]) {
      expect(parseStatus({ BackendState: 'NeedsLogin', AuthURL })).toEqual({ state: 'signed-out' })
    }
  })

  it('tells HTTPS on, off or unknown only from what Tailscale says', () => {
    const self = (extra: Record<string, unknown>) => ({ BackendState: 'Running', Self: { DNSName: `${NAME}.`, ...extra } })
    expect(parseStatus(self({ CapMap: { https: null } }))).toMatchObject({ https: true })
    expect(parseStatus(self({ Capabilities: ['https', 'funnel'] }))).toMatchObject({ https: true })
    expect(parseStatus({ ...self({}), CertDomains: [NAME] })).toMatchObject({ https: true })
    expect(parseStatus(self({ CapMap: { funnel: null } }))).toMatchObject({ https: false })
    expect(parseStatus(self({ Capabilities: [] }))).toMatchObject({ https: false })
    // No list at all (a renamed field) is "can't tell", never a yes.
    expect(parseStatus(self({}))).toMatchObject({ https: 'unknown' })
    expect(parseStatus(self({ CapMap: 'https' }))).toMatchObject({ https: 'unknown' })
    // A certificate name for some other machine says nothing about this one.
    expect(parseStatus({ ...self({}), CertDomains: ['other.tail1234.ts.net'] })).toMatchObject({ https: 'unknown' })
  })

  it("gives no name when Tailscale's isn't a sane DNS name", () => {
    for (const DNSName of ['', 'box', 'box..ts.net.', 'box.ts.net;rm -rf /', '-box.ts.net', 42, null, 'a'.repeat(64) + '.ts.net']) {
      expect(parseStatus({ BackendState: 'Running', Self: { DNSName, CapMap: {} } })).toEqual({ state: 'running', https: false })
    }
    expect(parseStatus({ BackendState: 'Running', Self: { DNSName: 'Box.Tail1234.TS.net.', CapMap: {} } })).toMatchObject({
      dnsName: NAME,
    })
  })

  it("says it can't tell for odd, empty or renamed JSON, never crashing or guessing yes", async () => {
    for (const json of [undefined, null, 42, 'Running', [], {}, { BackendState: 3 }, { State: 'Running' }, { BackendState: 'Exploded' }]) {
      expect(parseStatus(json)).toMatchObject({ state: 'unknown', failure: { kind: 'unknown' } })
    }
    expect(parseStatus({ BackendState: 'Running', Self: 'me' })).toEqual({ state: 'running', https: 'unknown' })
    for (const stdout of ['', 'not json', '{"BackendState":', 'null']) {
      const t = fakeTailscale({ reply: (args) => (args[0] === 'status' ? { code: 0, stdout } : undefined) })
      expect(await tailscaleState(t.options)).toMatchObject({ state: 'unknown' })
    }
  })

  it('on Linux, access denied gives the operator command for the user to run, and nothing runs it', async () => {
    const t = fakeTailscale({ reply: () => ({ code: 1, stderr: 'Access denied: watch IPN bus access denied' }) })
    const state = await tailscaleState(t.options)
    expect(state).toMatchObject({ state: 'unknown', failure: { kind: 'needs-operator', command: OPERATOR_COMMAND } })
    expect(state.state === 'unknown' && state.failure.message).toContain(OPERATOR_COMMAND)
    expect(t.calls.every((call) => call.args[0] === 'status')).toBe(true)
  })

  it('on a Mac, access denied asks for an admin instead', async () => {
    const t = fakeTailscale({ reply: () => ({ code: 1, stderr: 'Access denied' }) })
    const state = await tailscaleState({ ...t.options, platform: 'darwin' })
    // A kind of its own, so the Mac app can say it in its own words.
    expect(state).toMatchObject({ state: 'unknown', failure: { kind: 'needs-admin' } })
    expect(state.state === 'unknown' && state.failure.message).toMatch(/admin/)
    expect(state.state === 'unknown' && state.failure.command).toBeUndefined()
  })
})

describe('publishCore', () => {
  it('runs exactly serve --bg --https=<port> http://127.0.0.1:<core> and returns the address', async () => {
    const t = fakeTailscale()
    expect(await publishCore(t.options, { corePort: CORE })).toEqual({
      ok: true,
      url: `https://${NAME}/`,
      port: 443,
      already: false,
      warnings: [],
    })
    expect(t.changes()).toEqual([['serve', '--bg', '--https=443', KOTHAR]])
    expect(t.calls.map((call) => call.args.slice(0, 2))).toEqual([
      ['status', '--json'],
      ['serve', 'status'],
      ['serve', '--bg'],
      ['serve', 'status'],
    ])
    expect(t.calls.every((call) => call.timeoutMs! > 0 && call.signal)).toBe(true)
  })

  it('puts the port in the address when it is not 443', async () => {
    const t = fakeTailscale()
    expect(await publishCore(t.options, { corePort: CORE, port: 8443 })).toMatchObject({ ok: true, url: `https://${NAME}:8443/` })
    expect(t.changes()).toEqual([['serve', '--bg', '--https=8443', KOTHAR]])
  })

  it('publishing twice is harmless: the second time changes nothing', async () => {
    const t = fakeTailscale()
    await publishCore(t.options, { corePort: CORE })
    const second = await publishCore(t.options, { corePort: CORE })
    expect(second).toMatchObject({ ok: true, already: true, url: `https://${NAME}/` })
    expect(t.changes()).toHaveLength(1)
  })

  it("leaves someone else's site on the port alone, says what's there and offers another port", async () => {
    const theirs: Config = {
      TCP: { 443: { HTTPS: true } },
      Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: 'http://user:hunter2@127.0.0.1:3000/?token=abc' } } } },
    }
    const t = fakeTailscale({ config: structuredClone(theirs) })
    const result = await publishCore(t.options, { corePort: CORE })
    expect(result).toEqual({
      ok: false,
      failure: {
        kind: 'port-taken',
        message: 'Port 443 on Tailscale already serves a web server at 127.0.0.1:3000. Kothar left it alone. Try port 8443.',
        port: 443,
        holder: 'a web server at 127.0.0.1:3000',
        freePort: 8443,
      },
    })
    expect(JSON.stringify(result)).not.toMatch(/hunter2|token/)
    expect(t.changes()).toEqual([])
    expect(t.config()).toEqual(theirs)
  })

  it("publishing again with the user's own path beside Kothar's says it's already there, and changes nothing", async () => {
    const config: Config = { Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: KOTHAR }, '/files': { Path: '/srv' } } } } }
    const t = fakeTailscale({ config: structuredClone(config) })
    expect(await publishCore(t.options, { corePort: CORE })).toMatchObject({ ok: true, already: true, url: `https://${NAME}/` })
    expect(t.changes()).toEqual([])
    expect(t.config()).toEqual(config)
  })

  it("counts a path where Kothar isn't, a TCP forward, a foreground serve and another core as someone else's", async () => {
    const cases: [Config, string][] = [
      [{ Web: { [`${NAME}:443`]: { Handlers: { '/files': { Path: '/srv' } } } } }, 'files from a folder'],
      [{ TCP: { 443: { TCPForward: '127.0.0.1:22' } } }, 'a TCP forward'],
      [{ Foreground: { s1: kotharOn(443) } }, 'a web server at 127.0.0.1:4317'],
      [kotharOn(443, 'old-name.tail1234.ts.net'), 'a web server at 127.0.0.1:4317'],
      [{ Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4318' } } } } }, 'a web server at 127.0.0.1:4318'],
      [{ Web: { [`${NAME}:443`]: { Handlers: { '/': { Text: 'secret tskey-auth-kTEXT' } } } } }, 'a text page'],
    ]
    for (const [config, holder] of cases) {
      const t = fakeTailscale({ config })
      const result = await publishCore(t.options, { corePort: CORE })
      expect(result).toMatchObject({ ok: false, failure: { kind: 'port-taken', holder } })
      expect(JSON.stringify(result)).not.toContain('tskey')
      expect(t.changes()).toEqual([])
    }
  })

  it('offers the next free port, and none when all are taken', async () => {
    const taken = (ports: number[]): Config => ({ TCP: Object.fromEntries(ports.map((port) => [port, { TCPForward: '127.0.0.1:1' }])) })
    const t = fakeTailscale({ config: taken([443, 8443]) })
    expect(await publishCore(t.options, { corePort: CORE })).toMatchObject({ failure: { freePort: 4443 } })
    const full = fakeTailscale({ config: taken([443, 8443, 4443, 9443, 10443]) })
    const result = await publishCore(full.options, { corePort: CORE })
    expect(result.ok === false && result.failure.freePort).toBeUndefined()
    expect(result.ok === false && result.failure.message).not.toMatch(/Try port/)
  })

  it("won't publish where Funnel opens the port to the internet, and never touches Funnel", async () => {
    const t = fakeTailscale({ config: { ...kotharOn(443), AllowFunnel: { [`${NAME}:443`]: true } } })
    expect(await publishCore(t.options, { corePort: CORE })).toMatchObject({
      ok: false,
      failure: { kind: 'funnel-on', port: 443, freePort: 8443 },
    })
    expect(t.changes()).toEqual([])
  })

  it('stops before serve when HTTPS is off, pointing at the admin page', async () => {
    const t = fakeTailscale({ status: running({ Self: { DNSName: `${NAME}.`, CapMap: { funnel: null } } }) })
    const result = await publishCore(t.options, { corePort: CORE })
    expect(result).toMatchObject({ ok: false, failure: { kind: 'https-off', link: HTTPS_ADMIN_URL } })
    expect(result.ok === false && result.failure.message).toContain(HTTPS_ADMIN_URL)
    expect(t.calls.filter((call) => call.args[0] === 'serve')).toEqual([])
  })

  it("when HTTPS can't be told and serve exits 0 without publishing, says HTTPS is off with Tailscale's enable link", async () => {
    const link = 'https://login.tailscale.com/f/serve?node=nAbC123'
    const t = fakeTailscale({
      status: running({ Self: { DNSName: `${NAME}.` } }),
      servePrints: `Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         ${link}\n`,
    })
    expect(await publishCore(t.options, { corePort: CORE })).toMatchObject({ ok: false, failure: { kind: 'https-off', link } })
  })

  it('a serve that waits for a person ends as a clear failure, not a hang', async () => {
    const link = 'https://login.tailscale.com/f/serve?node=nAbC123'
    const waiting = fakeTailscale({
      status: running({ Self: { DNSName: `${NAME}.` } }),
      reply: (args) => (args[1] === '--bg' ? 'hang' : undefined),
      servePrints: `To enable, visit:\n\n         ${link}\n`,
    })
    const result = await publishCore({ ...waiting.options, serveTimeoutMs: 20 }, { corePort: CORE })
    expect(result).toMatchObject({ ok: false, failure: { kind: 'https-off', link } })
    // The serve was stopped; the config was read once more after it, in case it published anyway.
    expect(waiting.calls.find((call) => call.args[1] === '--bg')!.signal!.aborted).toBe(true)
    expect(waiting.calls.at(-1)!.args.slice(0, 2)).toEqual(['serve', 'status'])

    const silent = fakeTailscale({ reply: (args) => (args[1] === '--bg' ? 'hang' : undefined) })
    const quiet = await publishCore({ ...silent.options, serveTimeoutMs: 20 }, { corePort: CORE })
    expect(quiet).toMatchObject({ ok: false, failure: { kind: 'timed-out' } })
    expect(JSON.stringify(quiet)).not.toContain('tskey')
  })

  it('a hanging status read ends as timed out', async () => {
    const t = fakeTailscale({ reply: () => 'hang' })
    expect(await tailscaleState({ ...t.options, timeoutMs: 20 })).toMatchObject({ state: 'unknown', failure: { kind: 'timed-out' } })
  })

  it("the Machine's own time limit also counts as timed out", async () => {
    const t = fakeTailscale({ reply: () => ({ code: null, stderr: 'tailscale timed out after 11000ms' }) })
    expect(await tailscaleState(t.options)).toMatchObject({ state: 'unknown', failure: { kind: 'timed-out' } })
  })

  it('after a serve that timed out or failed, reads the config again: published is published', async () => {
    for (const serveThen of ['hang', { code: 1, stderr: 'context deadline exceeded' }] as const) {
      const t = fakeTailscale({ serveThen })
      const result = await publishCore({ ...t.options, serveTimeoutMs: 20 }, { corePort: CORE })
      expect(result).toEqual({ ok: true, url: `https://${NAME}/`, port: 443, already: false, warnings: [] })
    }
  })

  it('after a serve that timed out and did not publish, still says it timed out', async () => {
    const t = fakeTailscale({ reply: (args) => (args[1] === '--bg' ? 'hang' : undefined) })
    expect(await publishCore({ ...t.options, serveTimeoutMs: 20 }, { corePort: CORE })).toMatchObject({ ok: false, failure: { kind: 'timed-out' } })
  })

  it("takes down the entry Kothar left for its old port (KOTHAR_PORT changed) before publishing the new one", async () => {
    const old = 'http://127.0.0.1:4400'
    const t = fakeTailscale({ config: kotharOn(443, NAME, old) })
    const result = await publishCore(t.options, { corePort: CORE, oldCorePorts: [4400] })
    expect(result).toMatchObject({ ok: true, url: `https://${NAME}/`, already: false })
    expect(t.changes()).toEqual([
      ['serve', '--https=443', '--set-path=/', 'off'],
      ['serve', '--bg', '--https=443', KOTHAR],
    ])
  })

  it("takes down Kothar's old-port entry on another port too, and nothing of anyone else's", async () => {
    const config: Config = {
      TCP: { 8443: { HTTPS: true }, 9443: { HTTPS: true } },
      Web: {
        [`${NAME}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4400' } } },
        [`${NAME}:9443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } },
      },
    }
    const t = fakeTailscale({ config })
    expect(await publishCore(t.options, { corePort: CORE, oldCorePorts: [4400] })).toMatchObject({ ok: true, port: 443 })
    expect(t.changes()).toEqual([
      ['serve', '--https=8443', '--set-path=/', 'off'],
      ['serve', '--bg', '--https=443', KOTHAR],
    ])
    expect(t.config()?.Web?.[`${NAME}:9443`]).toBeDefined()
  })

  it("unpublish takes down an old core port's entry as well as the current one", async () => {
    const t = fakeTailscale({ config: kotharOn(8443, NAME, 'http://127.0.0.1:4400') })
    expect(await unpublishCore(t.options, { corePort: CORE, oldCorePorts: [4400] })).toMatchObject({ ok: true, removed: [8443] })
    expect(t.changes()).toEqual([['serve', '--https=8443', '--set-path=/', 'off']])
  })

  it("doesn't believe serve's exit 0 until the config shows Kothar there", async () => {
    const t = fakeTailscale({ servePrints: 'done' })
    expect(await publishCore(t.options, { corePort: CORE })).toMatchObject({ ok: false, failure: { kind: 'unknown' } })
  })

  it('refuses ports that are not whole numbers from 1 to 65535, before running anything', async () => {
    for (const [corePort, port] of [
      [0, 443],
      [65536, 443],
      [4317.5, 443],
      [Number.NaN, 443],
      [CORE, -1],
      [CORE, '443; rm -rf /'],
      ['4317', 443],
    ] as const) {
      const t = fakeTailscale()
      const result = await publishCore(t.options, { corePort: corePort as number, port: port as number })
      expect(result).toMatchObject({ ok: false, failure: { kind: 'unknown', message: expect.stringMatching(/port number/) } })
      expect(t.calls).toEqual([])
    }
  })

  it('gives a plain failure for each state Tailscale can be in', async () => {
    const cases: [Parameters<typeof fakeTailscale>[0], string][] = [
      [{ installed: [] }, 'not-installed'],
      [{ status: { BackendState: 'Stopped' } }, 'not-running'],
      [{ status: { BackendState: 'Starting' } }, 'starting'],
      [{ status: { BackendState: 'NeedsLogin' } }, 'signed-out'],
      [{ status: { BackendState: 'NeedsMachineAuth' } }, 'needs-approval'],
      [{ status: { BackendState: 'Running', Self: { CapMap: { https: null } } } }, 'unknown'],
      [{ reply: (args) => (args[1] === 'status' ? { code: 0, stdout: '[1,2]' } : undefined) }, 'unknown'],
      [{ reply: (args) => (args[1] === '--bg' ? { code: 1, stderr: 'Access denied: serve config denied' } : undefined) }, 'needs-operator'],
    ]
    for (const [setup, kind] of cases) {
      const t = fakeTailscale(setup)
      const result = await publishCore(t.options, { corePort: CORE })
      expect(result).toMatchObject({ ok: false, failure: { kind } })
      expect(result.ok === false && result.failure.message.length).toBeGreaterThan(10)
    }
  })

  it('passes on a sign-in link when signed out', async () => {
    const t = fakeTailscale({ status: { BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/1a2b3c4d5e' } })
    expect(await publishCore(t.options, { corePort: CORE })).toMatchObject({
      failure: { kind: 'signed-out', link: 'https://login.tailscale.com/a/1a2b3c4d5e' },
    })
  })
})

describe('unpublishCore', () => {
  it("removes only Kothar's handler, with --set-path=/ off, leaving every other entry alone", async () => {
    const others: Config = {
      TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true }, 22: { TCPForward: '127.0.0.1:22' } },
      Web: {
        [`${NAME}:443`]: { Handlers: { '/': { Proxy: KOTHAR } } },
        [`${NAME}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } },
      },
    }
    const t = fakeTailscale({ config: structuredClone(others) })
    expect(await unpublishCore(t.options, { corePort: CORE })).toEqual({ ok: true, removed: [443], warnings: [], live: [] })
    expect(t.changes()).toEqual([['serve', '--https=443', '--set-path=/', 'off']])
    expect(t.config()).toEqual({
      TCP: { 8443: { HTTPS: true }, 22: { TCPForward: '127.0.0.1:22' } },
      Web: { [`${NAME}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } },
    })
  })

  it("leaves another site's path on the same port standing", async () => {
    const t = fakeTailscale({
      config: { TCP: { 443: { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: KOTHAR }, '/docs': { Path: '/srv' } } } } },
    })
    expect(await unpublishCore(t.options, { corePort: CORE })).toMatchObject({ ok: true, removed: [443] })
    expect(t.config()!.Web![`${NAME}:443`]).toEqual({ Handlers: { '/docs': { Path: '/srv' } } })
  })

  it("does nothing when Kothar isn't published, even if something else is", async () => {
    const t = fakeTailscale({ config: { Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4318' } } } } } })
    expect(await unpublishCore(t.options, { corePort: CORE })).toEqual({ ok: true, removed: [], warnings: [], live: [] })
    expect(t.changes()).toEqual([])
  })

  it("leaves a foreground serve or another name's entry alone, and warns about the old name", async () => {
    const t = fakeTailscale({ config: { ...kotharOn(443, 'old.tail1234.ts.net'), Foreground: { s1: kotharOn(8443) } } })
    const result = await unpublishCore(t.options, { corePort: CORE })
    expect(result).toMatchObject({ ok: true, removed: [], warnings: [expect.stringMatching(/old name/)], live: ['https://old.tail1234.ts.net'] })
    expect(t.changes()).toEqual([])
  })

  it('can take down one port only', async () => {
    const t = fakeTailscale({ config: { TCP: { ...kotharOn(443).TCP, ...kotharOn(8443).TCP }, Web: { ...kotharOn(443).Web, ...kotharOn(8443).Web } } })
    expect(await unpublishCore(t.options, { corePort: CORE, port: 8443 })).toMatchObject({ ok: true, removed: [8443], live: [`https://${NAME}`] })
    expect(t.changes()).toEqual([['serve', '--https=8443', '--set-path=/', 'off']])
    expect(await publishedCore(t.options, { corePort: CORE })).toMatchObject({ kothar: [{ port: 443 }] })
  })

  it("says so when the handler is still there after off", async () => {
    const t = fakeTailscale({ config: kotharOn(443), reply: (args) => (args.at(-1) === 'off' ? { code: 0 } : undefined) })
    expect(await unpublishCore(t.options, { corePort: CORE })).toMatchObject({ ok: false, failure: { kind: 'unknown' } })
  })

  it('publish then unpublish leaves the config as it was', async () => {
    const theirs: Config = { TCP: { 22: { TCPForward: '127.0.0.1:22' } } }
    const t = fakeTailscale({ config: structuredClone(theirs) })
    await publishCore(t.options, { corePort: CORE })
    await unpublishCore(t.options, { corePort: CORE })
    expect(t.config()).toEqual({ ...theirs, Web: {} })
  })
})

describe('publishedCore', () => {
  it("lists Kothar's addresses", async () => {
    const t = fakeTailscale({ config: kotharOn(443) })
    expect(await publishedCore(t.options, { corePort: CORE })).toEqual({
      ok: true,
      kothar: [{ port: 443, url: `https://${NAME}/`, funnel: false }],
      warnings: [],
    })
  })

  it('reports Funnel on Kothar as a danger', async () => {
    const t = fakeTailscale({ config: { ...kotharOn(443), AllowFunnel: { [`${NAME}:443`]: true } } })
    const result = await publishedCore(t.options, { corePort: CORE })
    expect(result).toMatchObject({ ok: true, kothar: [{ port: 443, funnel: true }], warnings: [expect.stringMatching(/whole internet/)] })
  })

  it('reads empty configs as nothing published, and odd ones as unknown', async () => {
    for (const stdout of ['', '{}', 'null']) {
      const t = fakeTailscale({ reply: (args) => (args[1] === 'status' ? { code: 0, stdout } : undefined) })
      expect(await publishedCore(t.options, { corePort: CORE })).toEqual({ ok: true, kothar: [], warnings: [] })
    }
    for (const stdout of ['nope', '[]', '"x"', '{"Web":[]}', '{"Web":{"noport":{}}}', '{"TCP":{"abc":{}}}']) {
      const t = fakeTailscale({ reply: (args) => (args[1] === 'status' ? { code: 0, stdout } : undefined) })
      expect(await publishedCore(t.options, { corePort: CORE })).toMatchObject({ ok: false, failure: { kind: 'unknown' } })
    }
  })

  it('parseServe never takes a broken config for an empty one', () => {
    expect(parseServe(null, CORE)).toEqual([])
    expect(parseServe(undefined, CORE)).toBeUndefined()
    expect(parseServe({ Web: { [`${NAME}:443`]: 'x' } }, CORE)).toBeUndefined()
  })
})

describe('secrets in Tailscale output', () => {
  const secretStderr =
    'error: tskey-auth-kSECRET123-abcdef\nvisit https://login.tailscale.com/a/1a2b3c4d5e to authenticate\nAccess denied'

  it('never reach a result, a failure or a log', async () => {
    const log = vi.spyOn(console, 'log')
    const warn = vi.spyOn(console, 'warn')
    const error = vi.spyOn(console, 'error')
    const info = vi.spyOn(console, 'info')
    const results: unknown[] = []
    for (const reply of [
      () => ({ code: 1, stderr: secretStderr }),
      () => ({ code: 1, stderr: 'tskey-auth-kSECRET123', stdout: 'tskey-auth-kSECRET123' }),
      (args: string[]) => (args[1] === '--bg' ? { code: 2, stderr: secretStderr } : undefined),
      (args: string[]) => (args.at(-1) === 'off' ? { code: 1, stderr: secretStderr } : undefined),
    ]) {
      const t = fakeTailscale({ config: kotharOn(8443), reply })
      results.push(await tailscaleState(t.options))
      results.push(await publishCore(t.options, { corePort: CORE }))
      results.push(await unpublishCore(t.options, { corePort: CORE }))
      results.push(await publishedCore(t.options, { corePort: CORE }))
    }
    const text = JSON.stringify(results)
    expect(text).not.toMatch(/tskey|SECRET|login\.tailscale\.com\/a\//)
    for (const spy of [log, warn, error, info]) expect(spy).not.toHaveBeenCalled()
  })

  it('an enable link with anything extra after it is not passed on', async () => {
    const t = fakeTailscale({
      status: running({ Self: { DNSName: `${NAME}.` } }),
      servePrints: 'visit https://login.tailscale.com/f/serve?node=nAbC123&key=tskey-auth-kX',
    })
    const result = await publishCore(t.options, { corePort: CORE })
    expect(result).toMatchObject({ ok: false, failure: { kind: 'https-off', link: HTTPS_ADMIN_URL } })
    expect(JSON.stringify(result)).not.toContain('tskey')
  })
})

describe('remembering the core port Kothar published with', () => {
  it('keeps it in tailscale.json, 0600, and reads anything odd as nothing', () => {
    const garage = mkdtempSync(join(tmpdir(), 'kothar-ts-'))
    try {
      expect(publishedPorts(garage)).toEqual([])
      savePublishedPorts(garage, [4400, 4400])
      expect(publishedPorts(garage)).toEqual([4400])
      expect(statSync(join(garage, PUBLISHED_FILE)).mode & 0o777).toBe(0o600)
      savePublishedPorts(garage, [])
      expect(publishedPorts(garage)).toEqual([])
      writeFileSync(join(garage, PUBLISHED_FILE), '{"corePorts":[0,"x",70000,4317]}')
      expect(publishedPorts(garage)).toEqual([4317])
      writeFileSync(join(garage, PUBLISHED_FILE), 'not json')
      expect(publishedPorts(garage)).toEqual([])
    } finally {
      rmSync(garage, { recursive: true, force: true })
    }
  })

  it("retireOldEntries takes down only the old port's entry, never the current one or anyone else's", async () => {
    const config: Config = {
      TCP: { 443: { HTTPS: true }, 8443: { HTTPS: true }, 9443: { HTTPS: true } },
      Web: {
        [`${NAME}:443`]: { Handlers: { '/': { Proxy: KOTHAR } } },
        [`${NAME}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4400' } } },
        [`${NAME}:9443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } },
      },
    }
    const t = fakeTailscale({ config })
    expect(await retireOldEntries(t.options, { corePort: CORE, oldCorePorts: [4400, CORE] })).toEqual({ ok: true, removed: [8443], live: [`https://${NAME}`] })
    expect(t.changes()).toEqual([['serve', '--https=8443', '--set-path=/', 'off']])
    const none = fakeTailscale({ config })
    expect(await retireOldEntries(none.options, { corePort: CORE, oldCorePorts: [CORE] })).toEqual({ ok: true, removed: [], live: [] })
    expect(none.calls).toEqual([])
  })
})

// Over every call every test in this file made: Kothar never signs in, changes
// settings, resets Serve or touches Funnel. An afterAll, not a test, because a
// shuffled run (CI's `--sequence.shuffle`) can put any test first.
afterAll(() => {
  // A full run makes far more than 50 calls; a run narrowed with -t may make few.
  if (testsRun >= 40) expect(everyCall.length).toBeGreaterThan(50)
  const forbidden = new Set(['up', 'login', 'logout', 'down', 'set', 'funnel', 'reset', 'cert', 'switch'])
  for (const call of everyCall) {
    expect(['status', 'serve']).toContain(call.args[0])
    for (const arg of call.args) {
      expect(forbidden.has(arg)).toBe(false)
      expect(arg).not.toMatch(/funnel|operator|accept|advertise|authkey/i)
    }
    expect(call.timeoutMs).toBeGreaterThan(0)
  }
})
