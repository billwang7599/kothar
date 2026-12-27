import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { startBroker } from './broker.ts'
import { createComputers, type ServersState } from './computers.ts'

const FAKE_SSH = fileURLToPath(new URL('test-fixtures/fake-ssh.ts', import.meta.url))
const WINDOW = 'http://127.0.0.1:4317'
const LOCAL_URL = `${WINDOW}/#token=local-core-token`
const DEVICE = 'device-token-from-the-server-0123456789'
const HELLO = '{"type":"hello","app":"0.7.0","protocol":1,"min":1}'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-computers-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A Kothar server stand-in: pairs code ABCD-1234, takes DEVICE on its socket (else 4401), sends hello, echoes. */
async function fakeKothar(expectedOrigin: (port: number) => string) {
  let port = 0
  let silent = false
  const sockets: { origin?: string; url?: string }[] = []
  let token = DEVICE
  const http: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (silent) return res.writeHead(503).end()
      if (req.url === '/.well-known/kothar') return res.writeHead(200).end('{"app":"0.7.0","protocol":1,"name":"Bill’s box","pairing":"code"}')
      if (req.url === '/pair' && JSON.parse(body).code === 'ABCD-1234') return res.writeHead(200).end(JSON.stringify({ token, deviceId: 'dev1' }))
      if (req.url === '/pair') return res.writeHead(400).end('{"error":"expired"}')
      res.writeHead(404).end()
    })
  })
  const wss = new WebSocketServer({ server: http })
  wss.on('connection', (socket, req) => {
    sockets.push({ origin: req.headers.origin, url: req.url })
    const given = new URL(req.url ?? '/', 'ws://x').searchParams.get('token')
    if (given !== token || req.headers.origin !== expectedOrigin(port)) return socket.close(4401, 'Missing or wrong token')
    socket.send(HELLO)
    socket.on('message', (data) => socket.send(`echo:${data}`))
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  port = (http.address() as AddressInfo).port
  cleanups.push(() => {
    for (const client of wss.clients) client.terminate()
    wss.close()
    http.closeAllConnections()
    http.close()
  })
  return { port, sockets, revoke: () => (token = 'revoked'), silence: (on: boolean) => void (silent = on) }
}

function computers(dir: string, extra: { ssh?: Record<string, string>; startBroker?: typeof startBroker } = {}) {
  const opened: string[] = []
  const states: ServersState[] = []
  const log: string[] = []
  const sshLog = join(dir, 'ssh-log')
  const c = createComputers({
    dir,
    windowOrigin: WINDOW,
    local: { base: WINDOW, origin: WINDOW, token: 'local-core-token' },
    localUrl: LOCAL_URL,
    device: 'Test Mac',
    open: (url) => opened.push(url),
    onChange: (state) => states.push(state),
    ssh: { path: process.execPath, prefix: [FAKE_SSH], env: { ...process.env, FAKE_SSH_LOG: sshLog, ...extra.ssh } },
    log: (line) => log.push(line),
    ...(extra.startBroker && { startBroker: extra.startBroker }),
  })
  cleanups.push(() => c.close())
  const sshRuns = () =>
    existsSync(sshLog)
      ? readFileSync(sshLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; args: string[] })
      : []
  return { c, opened, states, log, sshRuns }
}

/** The window opening the URL it was sent to: its socket, as connection.ts would build it from the hash. */
function windowSocketFor(url: string) {
  const hash = new URLSearchParams(new URL(url).hash.slice(1))
  const core = new URL(hash.get('core')!)
  core.searchParams.set('token', hash.get('token')!)
  return new WebSocket(core, { origin: WINDOW })
}
const firstMessage = (socket: WebSocket) => new Promise<string>((resolve) => socket.once('message', (d) => resolve(String(d))))
const closeCode = (socket: WebSocket) => new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('computers', () => {
  it('This Mac with no server ever added: no file, no broker, no ssh', async () => {
    const dir = folder()
    const { c, sshRuns } = computers(dir)
    expect(await c.startUrl()).toBe(LOCAL_URL)
    expect(c.state()).toEqual({ computers: [], current: null, connection: 'here' })
    expect(readdirSync(dir)).toEqual([])
    expect(sshRuns()).toEqual([])
  })

  it('pairs over https, switches the window to the server through the broker, and back to This Mac', async () => {
    const dir = folder()
    const server = await fakeKothar((port) => `http://127.0.0.1:${port}`)
    const { c, opened, states } = computers(dir)
    const added = await c.add({ kind: 'tailscale', address: `http://127.0.0.1:${server.port}`, code: 'ABCD-1234' })
    expect(added).toMatchObject({ ok: true, computer: { name: 'Bill’s box', kind: 'tailscale', deviceId: 'dev1' } })
    const id = added.ok ? added.computer.id : ''

    expect(await c.connect(id)).toEqual({ ok: true })
    const url = new URL(opened.at(-1)!)
    expect(url.origin).toBe(WINDOW)
    expect(url.searchParams.get('computer')).toBe(id)
    const hash = new URLSearchParams(url.hash.slice(1))
    expect(hash.get('core')).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/)

    const window = windowSocketFor(opened.at(-1)!)
    expect(await firstMessage(window)).toBe(HELLO)
    await vi.waitFor(() => expect(c.status().connection).toBe('connected'))
    expect(server.sockets[0]!.origin).toBe(`http://127.0.0.1:${server.port}`)

    // Remembered: the next launch opens on it.
    expect(JSON.parse(readFileSync(join(dir, 'servers.json'), 'utf8')).current).toBe(id)

    const closed = closeCode(window)
    expect(await c.connect(null)).toEqual({ ok: true })
    expect(opened.at(-1)).toBe(LOCAL_URL)
    expect(await closed).toBe(1006)
    expect(c.status()).toEqual({ current: null, connection: 'here' })

    // Nothing the window could ever see holds the device token.
    expect(JSON.stringify({ states, opened, added, list: c.list(), status: c.status() })).not.toContain(DEVICE)
  })

  it('says plainly why pairing failed', async () => {
    const server = await fakeKothar(() => '')
    const { c } = computers(folder())
    expect(await c.add({ kind: 'tailscale', address: `http://127.0.0.1:${server.port}`, code: 'WRONG-1' })).toEqual({
      ok: false,
      error: { kind: 'code-expired', message: 'That code has expired. Run kothar server pair for a new one.' },
    })
    expect(await c.add({ kind: 'tailscale', address: 'http://box.tail1.ts.net', code: 'ABCD-1234' })).toMatchObject({ ok: false, error: { kind: 'insecure-url' } })
    expect(await c.add({ kind: 'ssh', host: '-oProxyCommand=x' })).toMatchObject({ ok: false, error: { kind: 'bad-host' } })
    expect(await c.add({ kind: 'nope' } as never)).toMatchObject({ ok: false })
    expect(await c.connect('missing')).toMatchObject({ ok: false, error: { kind: 'not-found' } })
  })

  it('shows signed out when the server revokes this device', async () => {
    const server = await fakeKothar((port) => `http://127.0.0.1:${port}`)
    const { c, opened, states } = computers(folder())
    const added = await c.add({ kind: 'tailscale', address: `http://127.0.0.1:${server.port}`, code: 'ABCD-1234' })
    await c.connect(added.ok ? added.computer.id : '')
    server.revoke()
    // The server takes the socket, then closes it with 4401: never shown as connected, not even for a moment, however
    // often the window tries.
    for (let i = 0; i < 2; i++) expect(await closeCode(windowSocketFor(opened.at(-1)!))).toBe(4401)
    await vi.waitFor(() => expect(c.status().connection).toBe('failed'))
    expect(c.status().error).toEqual({ kind: 'signed-out', message: 'Signed out of Bill’s box. Pair it again.' })
    expect(states.map((s) => s.connection)).not.toContain('connected')
  })

  it('starts the SSH tunnel again at once when the broker finds the link dead', async () => {
    const server = await fakeKothar((port) => `http://127.0.0.1:${port}`)
    let stale: (() => void) | undefined
    const { c, opened, sshRuns } = computers(folder(), {
      ssh: { FAKE_SSH_REPLY: JSON.stringify({ token: DEVICE, deviceId: 'dev1' }) },
      startBroker: (options) => {
        stale = options.onRemoteStale
        return startBroker(options)
      },
    })
    const added = await c.add({ kind: 'ssh', host: 'me@box', remotePort: server.port })
    await c.connect(added.ok ? added.computer.id : '')
    await vi.waitFor(async () => {
      const window = windowSocketFor(opened.at(-1)!)
      const hello = await Promise.race([firstMessage(window), closeCode(window).then(String)])
      window.close()
      expect(hello).toBe(HELLO)
    })
    const tunnels = () => sshRuns().filter((run) => run.args.includes('-L'))
    expect(tunnels()).toHaveLength(1)
    server.silence(true)
    stale?.()
    await vi.waitFor(() => expect(tunnels()).toHaveLength(2), { timeout: 10_000 })
    expect(alive(tunnels()[0]!.pid)).toBe(false)
  })

  it('pairs over SSH, tunnels, and quitting ends the ssh child', async () => {
    const dir = folder()
    const server = await fakeKothar((port) => `http://127.0.0.1:${port}`)
    const { c, opened, sshRuns } = computers(dir, { ssh: { FAKE_SSH_REPLY: JSON.stringify({ token: DEVICE, deviceId: 'dev1' }) } })
    const added = await c.add({ kind: 'ssh', host: 'me@box', remotePort: server.port })
    expect(added).toMatchObject({ ok: true, computer: { name: 'box', kind: 'ssh', address: 'me@box' } })
    await c.connect(added.ok ? added.computer.id : '')
    // The window retries until the tunnel is up, as connection.ts does.
    let hello = ''
    await vi.waitFor(async () => {
      const window = windowSocketFor(opened.at(-1)!)
      hello = await Promise.race([firstMessage(window), closeCode(window).then(String)])
      window.close()
      expect(hello).toBe(HELLO)
    })
    expect(server.sockets.at(-1)!.origin).toBe(`http://127.0.0.1:${server.port}`)
    const runs = sshRuns()
    expect(runs.map((r) => r.args.includes('-L'))).toEqual([false, true])
    expect(JSON.stringify(runs)).not.toContain(DEVICE)
    const tunnelPid = runs[1]!.pid
    expect(alive(tunnelPid)).toBe(true)

    await c.close()
    expect(alive(tunnelPid)).toBe(false)
  })

  describe('switching quickly', () => {
    /** Two SSH computers, each to its own server. */
    async function twoOverSsh() {
      const dir = folder()
      const one = await fakeKothar((port) => `http://127.0.0.1:${port}`)
      const two = await fakeKothar((port) => `http://127.0.0.1:${port}`)
      const setup = computers(dir, { ssh: { FAKE_SSH_REPLY: JSON.stringify({ token: DEVICE, deviceId: 'dev1' }) } })
      const add = async (port: number) => {
        const added = await setup.c.add({ kind: 'ssh', host: 'me@box', remotePort: port })
        return added.ok ? added.computer.id : ''
      }
      const tunnels = () => setup.sshRuns().filter((run) => run.args.includes('-L'))
      const toPort = (run: { args: string[] }) => Number(run.args[run.args.indexOf('-L') + 1]!.split(':').at(-1))
      return { ...setup, a: await add(one.port), b: await add(two.port), one, two, tunnels, toPort }
    }
    const answered = async (url: string) => {
      await vi.waitFor(async () => {
        const window = windowSocketFor(url)
        const first = await Promise.race([firstMessage(window), closeCode(window).then(String)])
        window.close()
        expect(first).toBe(HELLO)
      })
    }

    it('A then B at once: B is shown, and only B’s tunnel is left', async () => {
      const { c, a, b, two, opened, tunnels, toPort } = await twoOverSsh()
      expect(await Promise.all([c.connect(a), c.connect(b)])).toEqual([{ ok: true }, { ok: true }])
      expect(new URL(opened.at(-1)!).searchParams.get('computer')).toBe(b)
      expect(c.status().current).toBe(b)
      await answered(opened.at(-1)!)
      await vi.waitFor(() => expect(tunnels().filter((run) => alive(run.pid)).map(toPort)).toEqual([two.port]))
    })

    it('This Mac asked while a server is still starting: This Mac wins, and nothing is left running', async () => {
      const { c, a, opened, tunnels } = await twoOverSsh()
      expect(await Promise.all([c.connect(a), c.connect(null)])).toEqual([{ ok: true }, { ok: true }])
      expect(opened.at(-1)).toBe(LOCAL_URL)
      expect(c.status()).toEqual({ current: null, connection: 'here' })
      await vi.waitFor(() => expect(tunnels().filter((run) => alive(run.pid))).toEqual([]))
    })

    it('quitting in the middle of a switch leaves no tunnel and no broker', async () => {
      const { c, a, opened, tunnels } = await twoOverSsh()
      const switching = c.connect(a)
      await c.close()
      await switching
      expect(c.status().current).toBeNull()
      await vi.waitFor(() => expect(tunnels().filter((run) => alive(run.pid))).toEqual([]))
      // Whatever the window was sent, the broker behind it is gone.
      for (const url of opened.filter((u) => u !== LOCAL_URL)) expect(await closeCode(windowSocketFor(url))).toBe(1006)
    })

    it('remove while connecting to the same computer ends on This Mac, with nothing left running', async () => {
      const { c, a, opened, tunnels } = await twoOverSsh()
      const [connected, removed] = await Promise.all([c.connect(a), c.remove(a)])
      expect([connected, removed]).toEqual([{ ok: true }, { ok: true }])
      expect(opened.at(-1)).toBe(LOCAL_URL)
      expect(c.status().current).toBeNull()
      expect(c.list().computers.map((computer) => computer.id)).not.toContain(a)
      await vi.waitFor(() => expect(tunnels().filter((run) => alive(run.pid))).toEqual([]))
    })
  })

  it('reopens on the computer it showed last, and This Mac when that one is gone', async () => {
    const dir = folder()
    const server = await fakeKothar((port) => `http://127.0.0.1:${port}`)
    const first = computers(dir)
    const added = await first.c.add({ kind: 'tailscale', address: `http://127.0.0.1:${server.port}`, code: 'ABCD-1234' })
    const id = added.ok ? added.computer.id : ''
    await first.c.connect(id)
    await first.c.close()

    const second = computers(dir)
    const url = await second.c.startUrl()
    expect(new URL(url).searchParams.get('computer')).toBe(id)
    expect(await firstMessage(windowSocketFor(url))).toBe(HELLO)

    expect(await second.c.remove(id)).toEqual({ ok: true })
    expect(second.opened.at(-1)).toBe(LOCAL_URL)
    expect(second.c.state()).toEqual({ computers: [], current: null, connection: 'here' })
  })

  it('still switches when servers.json can’t be written (the last computer is only a hint)', async () => {
    const dir = folder()
    const server = await fakeKothar((port) => `http://127.0.0.1:${port}`)
    const { c, opened, log } = computers(dir)
    const added = await c.add({ kind: 'tailscale', address: `http://127.0.0.1:${server.port}`, code: 'ABCD-1234' })
    const id = added.ok ? added.computer.id : ''
    expect(await c.connect(id)).toEqual({ ok: true })
    // A full disk, or a folder that can't be written: nothing can be saved from here on.
    chmodSync(dir, 0o500)
    cleanups.push(() => chmodSync(dir, 0o700))

    expect(await c.connect(null)).toEqual({ ok: true })
    expect(opened.at(-1)).toBe(LOCAL_URL)
    expect(c.status()).toEqual({ current: null, connection: 'here' })

    expect(await c.connect(id)).toEqual({ ok: true })
    expect(new URL(opened.at(-1)!).searchParams.get('computer')).toBe(id)
    expect(await firstMessage(windowSocketFor(opened.at(-1)!))).toBe(HELLO)
    expect(c.status().current).toBe(id)
    // Only going back to This Mac needed a write (the file still names this computer), and it was logged.
    expect(log.filter((line) => line.includes('couldn’t save'))).toHaveLength(1)

    // Removing it fails, says so, and keeps it (shown on This Mac, as asked).
    const removed = await c.remove(id)
    expect(removed).toMatchObject({ ok: false, error: { kind: 'remove-failed' } })
    expect(removed.ok ? '' : removed.error.message).toMatch(/^Couldn’t remove .+: this Mac couldn’t save its list of computers\./)
    expect(c.list().computers.map((computer) => computer.id)).toEqual([id])
  })

  it('starts the broker again after it once failed to start', async () => {
    const server = await fakeKothar((port) => `http://127.0.0.1:${port}`)
    let starts = 0
    const { c, opened } = computers(folder(), {
      startBroker: (options) => (++starts === 1 ? Promise.reject(new Error('EADDRINUSE')) : startBroker(options)),
    })
    const added = await c.add({ kind: 'tailscale', address: `http://127.0.0.1:${server.port}`, code: 'ABCD-1234' })
    const id = added.ok ? added.computer.id : ''
    expect(await c.connect(id)).toMatchObject({ ok: false })
    expect(await c.connect(id)).toEqual({ ok: true })
    expect(await firstMessage(windowSocketFor(opened.at(-1)!))).toBe(HELLO)
    expect(starts).toBe(2)
  })

  it('renames', async () => {
    const server = await fakeKothar(() => '')
    const { c, states } = computers(folder())
    const added = await c.add({ kind: 'tailscale', address: `http://127.0.0.1:${server.port}`, code: 'ABCD-1234', name: 'Home' })
    const id = added.ok ? added.computer.id : ''
    expect(await c.rename(id, 'Studio')).toMatchObject({ ok: true, computer: { name: 'Studio' } })
    expect(c.rename(id, '')).toMatchObject({ ok: false, error: { kind: 'bad-name' } })
    expect(states.at(-1)!.computers[0]!.name).toBe('Studio')
  })
})
