import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, get, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComputerError } from './computer-errors.ts'
import { answers } from './pairing.ts'
import { nameLine, PAIR_COMMAND, pairArgs, pairOverSsh, sshFailure, sshTunnel, tunnelArgs, type SshRunner, type TunnelState } from './ssh.ts'

const FAKE_SSH = fileURLToPath(new URL('test-fixtures/fake-ssh.ts', import.meta.url))
const TOKEN = 'ssh-issued-device-token-0123456789'
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function fakeSsh(mode: string, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-ssh-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'log')
  const runner: SshRunner = { path: process.execPath, prefix: [FAKE_SSH], env: { ...process.env, FAKE_SSH_MODE: mode, FAKE_SSH_LOG: log, ...extra } }
  const runs = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { pid: number; args: string[] })
  return { runner, runs: Object.assign(runs, { log }) }
}

/** A stand-in for the server's core: answers /.well-known/kothar. */
async function fakeCore() {
  const http: Server = createServer((req, res) => {
    if (req.url === '/.well-known/kothar') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"app":"0.7.0","protocol":1,"name":"vps","pairing":"ssh"}')
    res.writeHead(200).end('core')
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => {
    http.closeAllConnections()
    http.close()
  })
  return (http.address() as AddressInfo).port
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const exitedSoon = (pid: number) =>
  vi.waitFor(() => {
    if (alive(pid)) throw new Error('still running')
  })

function watch() {
  const states: TunnelState[] = []
  const waiters: { test: (s: TunnelState) => boolean; resolve: (s: TunnelState) => void }[] = []
  const onState = (state: TunnelState) => {
    states.push(state)
    for (const waiter of [...waiters])
      if (waiter.test(state)) {
        waiters.splice(waiters.indexOf(waiter), 1)
        waiter.resolve(state)
      }
  }
  const next = (name: TunnelState['state']) => new Promise<TunnelState>((resolve) => waiters.push({ test: (s) => s.state === name, resolve }))
  return { states, onState, next }
}
const soon = () => new Promise<void>((resolve) => setImmediate(resolve))
const kindOf = async (run: () => Promise<unknown>) => {
  try {
    await run()
  } catch (error) {
    return error instanceof ComputerError ? error.kind : String(error)
  }
  return 'none'
}

describe('ssh arguments', () => {
  it('forward exactly one loopback port, keep host key checking, and put the host after --', () => {
    const args = tunnelArgs({ host: 'me@box', port: 2222, remotePort: 4317 }, 50123)
    expect(args).toEqual([
      '-N', '-T',
      '-a', '-x',
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15',
      '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'RemoteCommand=none', '-o', 'ForkAfterAuthentication=no',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
      '-L', '127.0.0.1:50123:127.0.0.1:4317',
      '-p', '2222',
      '--', 'me@box',
    ])
    expect(args.join(' ')).not.toMatch(/StrictHostKeyChecking|UserKnownHostsFile|ProxyCommand/)
    expect(pairArgs({ host: 'box', port: 22, remotePort: 4317 }).slice(-3)).toEqual(['--', 'box', PAIR_COMMAND])
  })

  it("leave the port to ~/.ssh/config unless the user typed one (a Port there isn't overridden by 22)", () => {
    // Found on a real server: a host whose ~/.ssh/config says `Port 47222` was dialled on 22 and refused.
    for (const args of [pairArgs({ host: 'box', port: 22, remotePort: 4317 }), tunnelArgs({ host: 'box', port: 22, remotePort: 4317 }, 50123), pairArgs({ host: 'box' } as never)]) {
      expect(args).not.toContain('-p')
    }
    expect(pairArgs({ host: 'box', port: 2222, remotePort: 4317 })).toEqual(expect.arrayContaining(['-p', '2222']))
  })

  it('keep the child the one ssh Kothar started, whatever ~/.ssh/config says (no sharing, forking or forwarding)', () => {
    for (const args of [pairArgs({ host: 'box', port: 22, remotePort: 4317 }), tunnelArgs({ host: 'box', port: 22, remotePort: 4317 }, 50123)]) {
      const before = args.slice(0, args.indexOf('--'))
      expect(before).toEqual(expect.arrayContaining(['-a', '-x', 'ControlMaster=no', 'ControlPath=none', 'ForkAfterAuthentication=no', 'RemoteCommand=none']))
    }
    // An ssh older than 8.7 doesn't know ForkAfterAuthentication: the same, without it.
    expect(tunnelArgs({ host: 'box', port: 22, remotePort: 4317 }, 50123, { noFork: false }).join(' ')).not.toContain('ForkAfterAuthentication')
  })

  it('refuses a hostile host or port before ssh ever starts', async () => {
    const spawn = vi.fn()
    for (const host of ['-oProxyCommand=touch /tmp/pwned', 'me@box -oProxyCommand=x', 'box\n-o', '-p'])
      expect(await kindOf(() => pairOverSsh({ host, port: 22, remotePort: 4317 }, 'x', { spawn }))).toBe('bad-host')
    expect(await kindOf(() => pairOverSsh({ host: 'box', port: 0, remotePort: 4317 }, 'x', { spawn }))).toBe('bad-port')
    expect(await kindOf(() => pairOverSsh({ host: 'box', port: 22, remotePort: 70000 }, 'x', { spawn }))).toBe('bad-port')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reads what went wrong from ssh, without passing its words on', () => {
    expect(sshFailure('Host key verification failed.', 255)).toBe('host-key-unknown')
    expect(sshFailure('WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.', 255)).toBe('host-key-changed')
    expect(sshFailure('me@box: Permission denied (publickey,password).', 255)).toBe('ssh-auth')
    expect(sshFailure('ssh: Could not resolve hostname box: nodename nor servname provided', 255)).toBe('host-not-found')
    expect(sshFailure('ssh: connect to host box port 22: Operation timed out', 255)).toBe('unreachable')
    expect(sshFailure('channel_setup_fwd_listener_tcpip: cannot listen to port: 5', 255)).toBe('forward-failed')
  })
})

describe('pairing over SSH', () => {
  it('takes the token from stdout; nothing secret is in argv', async () => {
    const { runner, runs } = fakeSsh('pair', { FAKE_SSH_REPLY: JSON.stringify({ token: TOKEN, deviceId: 'dev1' }) })
    expect(await pairOverSsh({ host: 'me@box', port: 22, remotePort: 4317 }, 'box', runner)).toEqual({ token: TOKEN, deviceId: 'dev1' })
    const [run] = runs()
    expect(run!.args).toEqual(pairArgs({ host: 'me@box', port: 22, remotePort: 4317 }))
    expect(JSON.stringify(run!.args)).not.toContain(TOKEN)
  })

  it.each([
    ['hostkey', 'host-key-unknown'],
    ['changed', 'host-key-changed'],
    ['auth', 'ssh-auth'],
    ['refused', 'unreachable'],
    ['nokothar', 'kothar-missing'],
  ])('ends a %s failure in a plain message, not a hang', async (mode, kind) => {
    const { runner } = fakeSsh(mode)
    expect(await kindOf(() => pairOverSsh({ host: 'box', port: 22, remotePort: 4317 }, 'box', runner))).toBe(kind)
  })

  it('refuses a reply that isn’t a token', async () => {
    const { runner } = fakeSsh('pair', { FAKE_SSH_REPLY: '{"error":"not running"}' })
    expect(await kindOf(() => pairOverSsh({ host: 'box', port: 22, remotePort: 4317 }, 'box', runner))).toBe('pair-failed')
  })

  it('works with an ssh older than 8.7, asking it once with ForkAfterAuthentication', async () => {
    const { runner, runs } = fakeSsh('pair', { FAKE_SSH_OLD: '1', FAKE_SSH_REPLY: JSON.stringify({ token: TOKEN, deviceId: 'dev1' }) })
    expect(await pairOverSsh({ host: 'box', port: 22, remotePort: 4317 }, 'box', runner)).toEqual({ token: TOKEN, deviceId: 'dev1' })
    expect(await pairOverSsh({ host: 'box', port: 22, remotePort: 4317 }, 'box', runner)).toEqual({ token: TOKEN, deviceId: 'dev1' })
    expect(runs().map((r) => r.args.includes('ForkAfterAuthentication=no'))).toEqual([true, false, false])
  })

  it('says so when there is no ssh', async () => {
    expect(await kindOf(() => pairOverSsh({ host: 'box', port: 22, remotePort: 4317 }, 'box', { path: '/nonexistent/ssh' }))).toBe('ssh-missing')
  })
})

// A server as ssh reaches it: fake-ssh's "remote" mode runs the command through a real sh -c, as a login shell would,
// with this home. kothar there is a script that logs its arguments and stdin, then does `body`.
function server(body: string | undefined, { onPath = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'kothar-home-'))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, onPath ? 'bin' : '.local/bin')
  mkdirSync(bin, { recursive: true })
  if (body !== undefined) {
    const kothar = join(bin, 'kothar')
    writeFileSync(kothar, `#!/bin/sh\nprintf '%s\\n' "$@" > "$HOME/args"\ncat > "$HOME/stdin"\n${body}\n`)
    chmodSync(kothar, 0o755)
  }
  const ssh = fakeSsh('remote', { FAKE_SSH_HOME: home, FAKE_SSH_PATH: onPath ? `${bin}:/usr/bin:/bin` : '/usr/bin:/bin' })
  const seen = () => ({ args: readFileSync(join(home, 'args'), 'utf8').trim().split('\n'), stdin: readFileSync(join(home, 'stdin'), 'utf8') })
  return { ...ssh, seen }
}
const REPLY = JSON.stringify({ token: TOKEN, deviceId: 'dev1' })

describe('the pairing command on the server', () => {
  it('survives the login shell: kothar gets exactly its arguments, and the name only on stdin', async () => {
    const { runner, runs, seen } = server(`echo '${REPLY}'`)
    const name = `Bill's "Mac" $(touch pwned) \`x\` ; rm -rf ~`
    expect(await pairOverSsh({ host: 'me@box', port: 22, remotePort: 4317 }, 'box', runner, name)).toEqual({ token: TOKEN, deviceId: 'dev1' })
    expect(seen().args).toEqual(['server', 'pair', '--issue', '--json', '--name-stdin'])
    expect(seen().stdin).toBe(`${JSON.stringify({ name })}\n`)
    expect(JSON.stringify(runs()[0]!.args)).not.toContain('Bill')
  })

  it('uses kothar on PATH when ~/.local/bin has none', async () => {
    const { runner, seen } = server(`echo '${REPLY}'`, { onPath: true })
    expect(await pairOverSsh({ host: 'box', port: 22, remotePort: 4317 }, 'box', runner, 'Mac')).toEqual({ token: TOKEN, deviceId: 'dev1' })
    expect(seen().args.at(-1)).toBe('--name-stdin')
  })

  it.each([
    ['no kothar at all (127)', undefined, 'kothar-missing', 'isn’t installed'],
    ['no core running', `echo "Kothar isn't running on this computer. Start it with: kothar server run" >&2; exit 1`, 'server-stopped', 'isn’t running on box'],
    ['a desktop core, not a server', `echo "This Kothar isn't running as a server. Quit it, then start it with: kothar server run." >&2; exit 1`, 'not-a-server', 'isn’t running as a server'],
    ['a usage error (2)', `echo "kothar server pair: --name-stdin takes one JSON line" >&2; exit 2`, 'pair-failed', 'Couldn’t pair'],
  ])('tells %s apart, in plain words', async (_case, body, kind, words) => {
    const { runner } = server(body)
    const error = await pairOverSsh({ host: 'box', port: 22, remotePort: 4317 }, 'box', runner, 'Mac').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ComputerError)
    expect((error as ComputerError).kind).toBe(kind)
    expect((error as ComputerError).message).toContain(words)
    expect((error as ComputerError).message).not.toMatch(/stderr|exit/)
  })

  it('keeps the stdin line to one JSON line under 1 KB, whatever the name', () => {
    for (const device of ['x'.repeat(5000), '"'.repeat(900), 'é'.repeat(900), 'a\nb\u0000c', '   '])
      expect(Buffer.byteLength(nameLine(device))).toBeLessThanOrEqual(1024)
    expect(nameLine('a\nb')).toBe('{"name":"a b"}\n')
    expect(JSON.parse(nameLine('"'.repeat(900))).name.length).toBe(100)
    expect(nameLine('  ')).toBe('{"name":"Mac"}\n')
  })
})

describe('the SSH tunnel', () => {
  async function tunnel(mode = 'tunnel') {
    const corePort = await fakeCore()
    const { runner, runs } = fakeSsh(mode)
    const seen = watch()
    const t = sshTunnel({
      address: { host: 'me@box', port: 22, remotePort: corePort },
      runner,
      probe: (port) => answers(`http://127.0.0.1:${port}`),
      onState: seen.onState,
      wait: soon,
    })
    cleanups.push(() => t.stop())
    return { t, runs, seen, corePort }
  }
  const through = (port: number) =>
    new Promise<string>((resolve, reject) =>
      get(`http://127.0.0.1:${port}/x`, (res) => {
        let body = ''
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve(body))
      }).on('error', reject),
    )

  it('comes up once Kothar answers through it, with the right forward', async () => {
    const { t, runs, seen, corePort } = await tunnel()
    const ready = await seen.next('ready')
    expect(ready.state === 'ready' && ready.port).toBe(t.port())
    expect(await through(t.port()!)).toBe('core')
    const [run] = runs()
    expect(run!.args).toContain(`127.0.0.1:${t.port()}:127.0.0.1:${corePort}`)
    expect(run!.args.at(-1)).toBe('me@box')
  })

  it('reports a drop and comes back by itself', async () => {
    const { t, runs, seen } = await tunnel()
    await seen.next('ready')
    const first = runs()[0]!.pid
    const reconnecting = seen.next('reconnecting')
    const readyAgain = seen.next('ready')
    process.kill(first, 'SIGKILL')
    expect(await reconnecting).toEqual({ state: 'reconnecting', error: 'unreachable' })
    await readyAgain
    expect(runs()).toHaveLength(2)
    expect(await through(t.port()!)).toBe('core')
  })

  it('starts again right away when the Mac wakes and the link is dead', async () => {
    const corePort = await fakeCore()
    const { runner, runs } = fakeSsh('tunnel')
    const seen = watch()
    let answering = true
    const t = sshTunnel({
      address: { host: 'box', port: 22, remotePort: corePort },
      runner,
      probe: async (port) => answering && answers(`http://127.0.0.1:${port}`),
      onState: seen.onState,
      // Probes (under a second) go on at once; a backoff never ends by itself: only wake() can cut it short.
      wait: (ms, signal) =>
        ms < 1_000 ? soon() : new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve()))),
    })
    cleanups.push(() => t.stop())
    await seen.next('ready')
    answering = false
    const reconnecting = seen.next('reconnecting')
    await t.wake()
    await reconnecting
    answering = true
    await seen.next('ready')
    expect(runs()).toHaveLength(2)
  })

  it('comes up through an ssh older than 8.7', async () => {
    const corePort = await fakeCore()
    const { runner, runs } = fakeSsh('tunnel', { FAKE_SSH_OLD: '1' })
    const seen = watch()
    const t = sshTunnel({ address: { host: 'box', port: 22, remotePort: corePort }, runner, probe: (port) => answers(`http://127.0.0.1:${port}`), onState: seen.onState, wait: soon })
    cleanups.push(() => t.stop())
    await seen.next('ready')
    expect(runs().map((r) => r.args.includes('ForkAfterAuthentication=no'))).toEqual([true, false])
    expect(seen.states.map((s) => s.state)).toEqual(['connecting', 'ready'])
  })

  // A wait as the real one: a probe's (under a second) is recorded and goes on at once; a backoff ends only by wake().
  function pacedWait(probeWaits: boolean[]) {
    return (ms: number, signal: AbortSignal) => {
      if (ms >= 1_000) return new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve())))
      // Whether this wait would return at once (an already aborted signal): a probe loop without a pause.
      probeWaits.push(signal.aborted)
      return soon()
    }
  }

  it('still waits between probes after waking during a backoff, rather than spinning', async () => {
    const corePort = await fakeCore()
    const { runner } = fakeSsh('refused')
    const seen = watch()
    const probeWaits: boolean[] = []
    const t = sshTunnel({
      address: { host: 'box', port: 22, remotePort: corePort },
      runner,
      // Kothar answers only after a few probes, as when ssh takes a moment to log in.
      probe: async (port) => probeWaits.length >= 5 && answers(`http://127.0.0.1:${port}`),
      onState: seen.onState,
      wait: pacedWait(probeWaits),
    })
    cleanups.push(() => t.stop())
    await seen.next('reconnecting')
    runner.env!.FAKE_SSH_MODE = 'tunnel'
    const ready = seen.next('ready')
    await t.wake()
    await ready
    expect(probeWaits.length).toBeGreaterThanOrEqual(5)
    expect(probeWaits).not.toContain(true)
  })

  it('still waits between probes after waking while connecting', async () => {
    const corePort = await fakeCore()
    const { runner } = fakeSsh('tunnel')
    const seen = watch()
    const probeWaits: boolean[] = []
    let woken: Promise<void> | undefined
    const t = sshTunnel({
      address: { host: 'box', port: 22, remotePort: corePort },
      runner,
      probe: async (port) => {
        if (probeWaits.length === 1) woken ??= t.wake()
        return probeWaits.length >= 5 && answers(`http://127.0.0.1:${port}`)
      },
      onState: seen.onState,
      wait: pacedWait(probeWaits),
    })
    cleanups.push(() => t.stop())
    await seen.next('ready')
    await woken
    expect(probeWaits).not.toContain(true)
  })

  it('tries a new port at once twice at most when a forward fails, then backs off with a plain message', async () => {
    const corePort = await fakeCore()
    const { runner, runs } = fakeSsh('fwdfail')
    const seen = watch()
    let backingOff!: () => void
    const backoff = new Promise<void>((resolve) => (backingOff = resolve))
    const t = sshTunnel({
      address: { host: 'box', port: 22, remotePort: corePort },
      runner,
      probe: (port) => answers(`http://127.0.0.1:${port}`),
      onState: seen.onState,
      wait: (ms, signal) => {
        if (ms < 1_000) return soon()
        backingOff()
        return new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve())))
      },
    })
    cleanups.push(() => t.stop())
    // Either it backs off, or (the bug) it logs in again and again without a pause.
    const loggedIn = (n: number) => vi.waitFor(() => expect(existsSync(runs.log) && runs().length).toBeGreaterThanOrEqual(n), { timeout: 5_000 })
    await Promise.race([backoff, loggedIn(8)])
    expect(runs()).toHaveLength(3)
    expect(seen.states.at(-1)).toEqual({ state: 'reconnecting', error: 'forward-failed' })
  })

  it('stops for good, with a message, when the host key needs checking', async () => {
    const { runs, seen } = await tunnel('hostkey')
    expect(await seen.next('failed')).toEqual({ state: 'failed', error: 'host-key-unknown' })
    expect(runs()).toHaveLength(1)
  })

  it('ends its ssh child when stopped, and leaves nothing behind', async () => {
    const { t, runs, seen } = await tunnel()
    await seen.next('ready')
    const pid = runs()[0]!.pid
    expect(alive(pid)).toBe(true)
    await t.stop()
    await exitedSoon(pid)
    expect(seen.states.at(-1)).toEqual({ state: 'stopped' })
    expect(t.port()).toBeUndefined()
  })

  it('ends its ssh child on stopNow (the app quitting)', async () => {
    const { t, runs, seen } = await tunnel()
    await seen.next('ready')
    const pid = runs()[0]!.pid
    t.stopNow()
    await exitedSoon(pid)
  })
})
