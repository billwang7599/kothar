import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createFakeAdapter } from '@kothar/core/fake'
import { newCliToken, writeCliAccess } from '@kothar/core/cli-access'
import type { Machine } from '@kothar/core/shared'
import { publishedPorts, savePublishedPorts } from '@kothar/core/tailscale'
import { sandboxingMachine } from '@kothar/core/test-machine'
// The core's own modules, which it doesn't export: tests only.
import { openCore } from '../../core/src/core.ts'
import { openRemoteAccess, type RemoteAccess } from '../../core/src/remote-access.ts'
import { startServer } from '../../core/src/server.ts'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { garageOf } from './client.ts'
import { run } from './commands.ts'
import { NAME_STDIN_LIMIT, SERVER_NOT_RUNNING, tailscaleRunner, type ServerIo } from './server-commands.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const WINDOW_TOKEN = 'window-token-that-must-never-show'
const UI = 'http://localhost:4318'

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-server-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// A core with the CLI's file in its garage; with server, its front door open as `kothar server run` opens it.
// tailscale: what the window's switch runs.
async function start({ server = true, garage = tempDir(), tailscale = fakeTailscale().machine }: { server?: boolean; garage?: string; tailscale?: Pick<Machine, 'run'> } = {}) {
  const core = openCore({ garage, adapters: [createFakeAdapter()], defaultEngine: 'fake', machine: sandboxingMachine })
  const access = server ? openRemoteAccess({ garage, app: '9.9.9', name: 'box' }) : undefined
  const cliToken = newCliToken()
  const http = await startServer({
    core,
    port: 0,
    uiOrigin: UI,
    token: WINDOW_TOKEN,
    cliToken,
    ...(access && { access }),
    phone: { open: () => openRemoteAccess({ garage, app: '9.9.9', name: 'box' }), tailscale: { machine: tailscale, cwd: garage, platform: 'linux' }, garage },
  })
  const remove = writeCliAccess(garage, { port: http.port, token: cliToken, pid: process.pid })
  let stopped: Promise<void> | undefined
  const stop = () => (stopped ??= (async () => (remove(), await http.close(), await core.close()))())
  cleanups.push(stop)
  return { stop, garage, access: access as RemoteAccess, cliToken, port: http.port }
}

// A pretend tailscale: running, HTTPS on, and a Serve config that serve really changes.
const NAME = 'box.tail1234.ts.net'
function fakeTailscale() {
  const calls: string[][] = []
  // Called before each command: what it returns is the answer instead, with nothing done.
  let before: ((args: string[]) => Awaited<ReturnType<Machine['run']>> | undefined | Promise<undefined>) | undefined
  let config: { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers: Record<string, { Proxy: string }> }> } = {}
  const machine: Pick<Machine, 'run'> = {
    run: async (_command, args) => {
      calls.push(args)
      const instead = await before?.(args)
      if (instead) return instead
      if (args[0] === 'status') return { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${NAME}.`, CapMap: { https: null } } }), stderr: '' }
      if (args[1] === 'status') return { code: 0, stdout: JSON.stringify(config), stderr: '' }
      const port = /^--https=(\d+)$/.exec(args.find((a) => a.startsWith('--https=')) ?? '')![1]!
      const key = `${NAME}:${port}`
      if (args.at(-1) === 'off') {
        delete config.Web?.[key]
        delete config.TCP?.[port]
      } else {
        config = { TCP: { ...config.TCP, [port]: { HTTPS: true } }, Web: { ...config.Web, [key]: { Handlers: { '/': { Proxy: args.at(-1)! } } } } }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  // Serves Kothar under another name too (an old machine name): only Tailscale's admin can take that down.
  const addOldName = (host: string, target: string) => {
    config = { TCP: { ...config.TCP, 443: { HTTPS: true } }, Web: { ...config.Web, [`${host}:443`]: { Handlers: { '/': { Proxy: target } } } } }
  }
  return {
    machine,
    calls,
    addOldName,
    before: (hook: typeof before) => void (before = hook),
    changes: () => calls.filter((args) => args[0] === 'serve' && args[1] !== 'status'),
    // What Serve sends where: { 'box.tail1234.ts.net:443': 'http://127.0.0.1:4317' }.
    entries: () => Object.fromEntries(Object.entries(config.Web ?? {}).map(([at, web]) => [at, web.Handlers['/']!.Proxy])),
  }
}

// One request from this computer's own window, and its answer.
async function askWindow(port: number, message: { type: string } & Record<string, unknown>, expected: string): Promise<Record<string, unknown>> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${WINDOW_TOKEN}`, { origin: UI })
  cleanups.push(() => socket.terminate())
  return new Promise((resolve, reject) => {
    socket.on('error', reject)
    socket.on('open', () => socket.send(JSON.stringify(message)))
    socket.on('message', (data) => {
      const answer = JSON.parse(String(data)) as Record<string, unknown>
      if (answer.type === expected) resolve(answer)
      else if (answer.type === 'access.error') reject(new Error(String(answer.message)))
    })
  })
}

async function kothar(garage: string, argv: string[], extra: Partial<ServerIo> = {}) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env: { KOTHAR_GARAGE: garage },
    stdout: (text) => void (out += text),
    stderr: (text) => void (err += text),
    ...extra,
  })
  return { code, out, err }
}
const stdin = (text: string) => async () => text

it('pair --issue --json --name-stdin prints only a device token that the core accepts', async () => {
  const { garage, access, cliToken } = await start()
  const { code, out, err } = await kothar(garage, ['server', 'pair', '--issue', '--json', '--name-stdin'], { stdin: stdin('{"name":"Bill\'s MacBook"}\n') })
  expect(code).toBe(0)
  expect(err).toBe('')
  const issued = JSON.parse(out)
  expect(Object.keys(issued).sort()).toEqual(['deviceId', 'token'])
  expect(access.verify(issued.token)).toBe(issued.deviceId)
  expect(access.devices()).toMatchObject([{ id: issued.deviceId, name: "Bill's MacBook" }])
  expect(out).not.toContain(cliToken)
  expect(out).not.toContain(WINDOW_TOKEN)
})

it('refuses --issue without --json, and a name line past the limit, before making a device', async () => {
  const { garage, access } = await start()
  expect((await kothar(garage, ['server', 'pair', '--issue'])).code).toBe(2)
  const long = JSON.stringify({ name: 'x'.repeat(NAME_STDIN_LIMIT) })
  const tooLong = await kothar(garage, ['server', 'pair', '--issue', '--json', '--name-stdin'], { stdin: stdin(long) })
  expect(tooLong.code).toBe(2)
  expect((await kothar(garage, ['server', 'pair', '--issue', '--json', '--name-stdin'], { stdin: stdin('not json') })).code).toBe(2)
  expect(access.devices()).toEqual([])
})

it('makes a one-time code, lists devices without their tokens, and signs one out at once', async () => {
  const { garage, access, cliToken } = await start()
  const paired = await kothar(garage, ['server', 'pair'])
  expect(paired.code).toBe(0)
  expect(paired.out).toMatch(/Pairing code: KOTHAR-[0-9A-Z]{5}-[0-9A-Z]{5}/)
  const { out } = await kothar(garage, ['server', 'pair', '--issue', '--json', '--name-stdin'], { stdin: stdin('{"name":"Laptop"}') })
  const { token, deviceId } = JSON.parse(out)

  const listed = await kothar(garage, ['server', 'devices'])
  expect(listed.out).toContain(`${deviceId}  Laptop  paired`)
  expect(listed.out).toContain('never connected')
  const json = JSON.parse((await kothar(garage, ['server', 'devices', '--json'])).out)
  expect(json.devices).toMatchObject([{ id: deviceId, name: 'Laptop' }])
  for (const text of [paired.out, listed.out, JSON.stringify(json)]) {
    expect(text).not.toContain(token)
    expect(text).not.toContain(cliToken)
    expect(text).not.toContain(WINDOW_TOKEN)
  }

  const revoked = await kothar(garage, ['server', 'revoke', deviceId])
  expect(revoked).toMatchObject({ code: 0, err: '' })
  expect(revoked.out).toContain('Signed out Laptop.')
  expect(access.verify(token)).toBeUndefined()
  expect((await kothar(garage, ['server', 'devices'])).out).toContain('No computers are paired yet')
  expect(await kothar(garage, ['server', 'revoke', deviceId])).toMatchObject({ code: 1, err: expect.stringContaining('No such device.') })
})

it('shows the core\'s warning exactly as written when a sign-out could not be saved', async () => {
  const { garage, access } = await start()
  const { out } = await kothar(garage, ['server', 'pair', '--issue', '--json'], { stdin: stdin('') })
  const { deviceId } = JSON.parse(out)
  // The main folder can't be written: the sign-out holds in memory only.
  chmodSync(garage, 0o500)
  cleanups.push(() => chmodSync(garage, 0o700))
  const revoked = await kothar(garage, ['server', 'revoke', deviceId])
  const warning = access.unsaved()
  expect(warning).toBeDefined()
  expect(revoked.err).toBe(`${warning}\n`)
  expect(revoked.code).toBe(1)
})

it('says plainly when no core runs, and when the running Kothar is not a server', async () => {
  const empty = tempDir()
  expect(await kothar(empty, ['server', 'devices'])).toMatchObject({ code: 1, err: expect.stringContaining(SERVER_NOT_RUNNING) })
  const desktop = await start({ server: false })
  const { code, err } = await kothar(desktop.garage, ['server', 'pair'])
  expect(code).toBe(1)
  expect(err).toContain("isn't running as a server")
})

it('runs no tailscale for expose without --tailscale', async () => {
  const { garage } = await start()
  const t = fakeTailscale()
  const { code, out } = await kothar(garage, ['server', 'expose'], { tailscale: t.machine })
  expect(code).toBe(0)
  expect(out).toContain('kothar server expose --tailscale')
  expect(t.calls).toEqual([])
})

it('exposes on Tailscale with the real core port, lets devices come from that address, and takes both down again', async () => {
  const { garage, access, port } = await start()
  const t = fakeTailscale()
  const exposed = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
  expect(exposed.code).toBe(0)
  expect(exposed.out).toContain(`https://${NAME}/`)
  expect(t.calls).toContainEqual(['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`])
  expect(access.publicOrigins()).toEqual([`https://${NAME}`])

  const status = await kothar(garage, ['server', 'status'], { tailscale: t.machine, platform: 'linux' })
  expect(status.out).toContain('Kothar server 9.9.9 (box)')
  expect(status.out).toContain(`Listening on 127.0.0.1:${port}`)
  expect(status.out).toContain(`Tailscale: https://${NAME}/`)

  const down = await kothar(garage, ['server', 'unexpose'], { tailscale: t.machine, platform: 'linux' })
  expect(down.code).toBe(0)
  expect(t.calls).toContainEqual(['serve', '--https=443', '--set-path=/', 'off'])
  expect(access.publicOrigins()).toEqual([])
})

it('unexpose forgets an address already taken down in Tailscale by hand, so status stops calling it stale', async () => {
  const { garage, access } = await start()
  const t = fakeTailscale()
  expect((await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })).code).toBe(0)
  // The user took it down in Tailscale themselves: nothing of Kothar's is left there.
  await t.machine.run('tailscale', ['serve', '--https=443', '--set-path=/', 'off'], { cwd: '/' })
  expect((await kothar(garage, ['server', 'status'], { tailscale: t.machine, platform: 'linux' })).err).toContain('Not shared on Tailscale any more')
  const down = await kothar(garage, ['server', 'unexpose'], { tailscale: t.machine, platform: 'linux' })
  expect(down.code).toBe(0)
  expect(access.publicOrigins()).toEqual([])
  expect((await kothar(garage, ['server', 'status'], { tailscale: t.machine, platform: 'linux' })).err).not.toContain('Not shared on Tailscale any more')
})

it('unexpose keeps an address Tailscale still serves Kothar on, and forgets only the gone ones', async () => {
  const { garage, access, port } = await start()
  const t = fakeTailscale()
  expect((await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })).code).toBe(0)
  // Tailscale still sends an old machine name to this core: unexpose can't take that down, so a device may still
  // come from it. Another saved address is long gone.
  t.addOldName('old.tail1234.ts.net', `http://127.0.0.1:${port}`)
  access.setPublicOrigin('https://old.tail1234.ts.net', true)
  access.setPublicOrigin('https://gone.tail1234.ts.net:8443', true)
  const down = await kothar(garage, ['server', 'unexpose'], { tailscale: t.machine, platform: 'linux' })
  expect(down.code).toBe(0)
  expect(access.publicOrigins()).toEqual(['https://old.tail1234.ts.net'])
})

it('when Tailscale is missing or signed out, unexpose still stops devices coming through it and says what is left', async () => {
  const { garage, access } = await start()
  const t = fakeTailscale()
  expect((await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })).code).toBe(0)
  const signedOut: Pick<Machine, 'run'> = {
    run: async (_command, args) =>
      args[0] === 'status' ? { code: 0, stdout: JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: '' }), stderr: '' } : { code: 1, stdout: '', stderr: '' },
  }
  const out = await kothar(garage, ['server', 'unexpose'], { tailscale: signedOut, platform: 'linux' })
  expect(out.code).toBe(1)
  expect(access.publicOrigins()).toEqual([])
  expect(out.err).toContain('signed out')
  expect(out.err).toContain('No computer can reach Kothar through Tailscale now')
  // Still remembered, so the entry can be found and taken down once Tailscale is back.
  expect(publishedPorts(garage)).not.toEqual([])

  const missing: Pick<Machine, 'run'> = { run: async () => ({ code: 127, stdout: '', stderr: '' }) }
  access.setPublicOrigin(`https://${NAME}`, true)
  const gone = await kothar(garage, ['server', 'unexpose'], { tailscale: missing, platform: 'linux' })
  expect(gone.code).toBe(0)
  expect(access.publicOrigins()).toEqual([])
  expect(publishedPorts(garage)).toEqual([])
})

it('after the core port changed, expose takes down the old entry first and remembers the new port', async () => {
  const { garage, port } = await start()
  const t = fakeTailscale()
  // Shared before with a core on another port: Serve still sends 443 there.
  await t.machine.run('tailscale', ['serve', '--bg', '--https=443', 'http://127.0.0.1:4400'], { cwd: '/' })
  savePublishedPorts(garage, [4400])
  const status = await kothar(garage, ['server', 'status'], { tailscale: t.machine, platform: 'linux' })
  expect(status.err).toContain("Kothar's port changed since it was shared on Tailscale")
  t.calls.length = 0
  const exposed = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
  expect(exposed.code).toBe(0)
  expect(t.calls.filter((a) => a[0] === 'serve' && a[1] !== 'status')).toEqual([
    ['serve', '--https=443', '--set-path=/', 'off'],
    ['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`],
  ])
  expect(publishedPorts(garage)).toEqual([port])
  await kothar(garage, ['server', 'unexpose'], { tailscale: t.machine, platform: 'linux' })
  expect(publishedPorts(garage)).toEqual([])
})

describe('when sharing fails', () => {
  const BROKEN = { code: 1, stdout: '', stderr: 'boom' }
  // A folder where the file's temp name goes, so that one file can't be saved.
  const blockSaving = (garage: string, file: string) => mkdirSync(join(garage, `${file}.tmp`))

  it('expose with a damaged devices file runs no tailscale and says what to fix', async () => {
    const garage = tempDir()
    writeFileSync(join(garage, 'devices.json'), '{broken')
    await start({ garage })
    const t = fakeTailscale()
    const { code, err } = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(err).toContain("isn't valid JSON")
    expect(err).toContain('Fix or move it, then restart Kothar')
    expect(t.calls).toEqual([])
    expect(publishedPorts(garage)).toEqual([])
  })

  it.each(['devices.json', 'tailscale.json'])('expose takes its entry down again when %s can’t be saved', async (file) => {
    const { garage, access } = await start()
    blockSaving(garage, file)
    const t = fakeTailscale()
    const { code, err } = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(err).toContain('couldn’t save')
    expect(err).not.toContain('unexpose')
    expect(t.entries()).toEqual({})
    expect(access.publicOrigins()).toEqual([])
  })

  it('expose leaves an entry that was there before, and says it’s still there and how to take it down', async () => {
    const { garage, access, port } = await start()
    const t = fakeTailscale()
    await t.machine.run('tailscale', ['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`], { cwd: '/' })
    blockSaving(garage, 'devices.json')
    const { code, err } = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(err).toContain('may still be in Tailscale')
    expect(err).toContain('kothar server unexpose')
    expect(t.entries()).toEqual({ [`${NAME}:443`]: `http://127.0.0.1:${port}` })
    expect(access.publicOrigins()).toEqual([])
  })

  it('expose takes its entry down when the core quits before it’s told', async () => {
    const { garage, stop } = await start()
    const t = fakeTailscale()
    t.before(async (args) => (args[1] === 'status' && t.calls.length === 4 ? void (await stop()) : undefined))
    const { code, err } = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(err).toContain('The core closed the connection')
    expect(t.entries()).toEqual({})
  })

  // expose runs status, serve status, serve --bg, serve status: from the nth on, Tailscale stops answering.
  it.each([1, 2, 3, 4])('expose leaves nothing on, or says so, when Tailscale fails from command %i on', async (nth) => {
    const { garage, access } = await start()
    const t = fakeTailscale()
    t.before(() => (t.calls.length >= nth ? BROKEN : undefined))
    const { code, err } = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(access.publicOrigins()).toEqual([])
    const left = Object.keys(t.entries()).length > 0
    expect(left).toBe(nth === 4)
    // Failing from the third on, Kothar can't see whether its entry went up either.
    if (nth >= 3) expect(err).toContain('kothar server unexpose')
    else expect(err).not.toContain('unexpose')
  })

  it('expose takes its entry down when only the check after it failed', async () => {
    const { garage, access } = await start()
    const t = fakeTailscale()
    t.before(() => (t.calls.length === 4 ? BROKEN : undefined))
    const { code, err } = await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(err).not.toContain('unexpose')
    expect(t.entries()).toEqual({})
    expect(access.publicOrigins()).toEqual([])
  })

  it('expose on another port that’s taken says sharing is still on at the first address', async () => {
    const { garage, port } = await start()
    const t = fakeTailscale()
    expect((await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })).code).toBe(0)
    await t.machine.run('tailscale', ['serve', '--bg', '--https=8443', 'http://127.0.0.1:3000'], { cwd: '/' })
    const { code, err } = await kothar(garage, ['server', 'expose', '--tailscale', '--port', '8443'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(err).toContain('--port 4443')
    expect(err).toContain(`still allowed at https://${NAME}/`)
    expect(t.entries()).toEqual({ [`${NAME}:443`]: `http://127.0.0.1:${port}`, [`${NAME}:8443`]: 'http://127.0.0.1:3000' })
  })

  it('unexpose that can’t save says so and that the address is still allowed', async () => {
    const { garage, access } = await start()
    const t = fakeTailscale()
    await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: t.machine, platform: 'linux' })
    blockSaving(garage, 'devices.json')
    const { code, err } = await kothar(garage, ['server', 'unexpose'], { tailscale: t.machine, platform: 'linux' })
    expect(code).toBe(1)
    expect(err).toContain('couldn’t save')
    expect(err).toContain(`still allowed at https://${NAME}/`)
    expect(t.entries()).toEqual({})
    expect(access.publicOrigins()).toEqual([`https://${NAME}`])
  })
})

describe('the window and the CLI at the same time', () => {
  // Holds the first command `held` picks until release().
  function holding(t: ReturnType<typeof fakeTailscale>, held: (args: string[]) => boolean) {
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let reached!: () => void
    const atIt = new Promise<void>((resolve) => (reached = resolve))
    t.before(async (args) => {
      if (!held(args)) return undefined
      held = () => false
      reached()
      await released
      return undefined
    })
    return { atIt, release }
  }
  // On: the entry, the address and the saved port. Off: none of them. Never some.
  const settled = (garage: string, access: RemoteAccess, t: ReturnType<typeof fakeTailscale>) => ({
    entry: Object.keys(t.entries()).length > 0,
    address: access.publicOrigins().length > 0,
    port: publishedPorts(garage).length > 0,
  })
  const OFF = { entry: false, address: false, port: false }

  it('a switch turned off while expose runs leaves everything off, not an entry Kothar forgot', async () => {
    const shared = fakeTailscale()
    // The window's own view of the same Tailscale: its read after taking the entry down answers late, with what it saw.
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let reached!: () => void
    const atIt = new Promise<void>((resolve) => (reached = resolve))
    let tookDown = false
    let held = false
    const windows: Pick<Machine, 'run'> = {
      run: async (command, args, options) => {
        const answer = await shared.machine.run(command, args, options)
        if (args.at(-1) === 'off') tookDown = true
        else if (tookDown && !held && args[1] === 'status') {
          held = true
          reached()
          await released
        }
        return answer
      },
    }
    const { garage, access, port } = await start({ tailscale: windows })
    expect((await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: shared.machine, platform: 'linux' })).code).toBe(0)
    const off = askWindow(port, { type: 'access.phone.set', on: false }, 'access.phone')
    await atIt
    expect((await kothar(garage, ['server', 'expose', '--tailscale'], { tailscale: shared.machine, platform: 'linux' })).code).toBe(0)
    release()
    expect(await off).toMatchObject({ on: false })
    expect(settled(garage, access, shared)).toEqual(OFF)
  })

  it('an unexpose that lands while the switch turns on doesn’t leave the window saying on with nothing shared', async () => {
    const shared = fakeTailscale()
    const hold = fakeTailscale()
    const { atIt, release } = holding(hold, () => true)
    // Held just before the core is told: after the read that shows the window's new entry.
    let published = false
    const windows: Pick<Machine, 'run'> = {
      run: async (command, args, options) => {
        const answer = await shared.machine.run(command, args, options)
        if (args[1] === '--bg') published = true
        else if (published && args[1] === 'status') await hold.machine.run(command, args, options)
        return answer
      },
    }
    const { garage, access, port } = await start({ tailscale: windows })
    const on = askWindow(port, { type: 'access.phone.set', on: true }, 'access.phone')
    await atIt
    expect((await kothar(garage, ['server', 'unexpose'], { tailscale: shared.machine, platform: 'linux' })).code).toBe(0)
    release()
    expect(await on).toMatchObject({ on: true, url: `https://${NAME}/` })
    expect(settled(garage, access, shared)).toEqual({ entry: true, address: true, port: true })
  })
})

it('against an older core, expose and unexpose say to restart it before running tailscale', async () => {
  const garage = tempDir()
  // What 0.6.0 answers: it knows access.devices.list, and nothing of access.sharing.*.
  const old = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  cleanups.push(() => new Promise((resolve) => (old.clients.forEach((client) => client.terminate()), old.close(() => resolve()))))
  old.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'snapshot', chats: [] }))
    socket.on('message', (data) => {
      const { type } = JSON.parse(String(data))
      socket.send(JSON.stringify(type === 'access.devices.list' ? { type: 'access.devices', devices: [], publicOrigins: [] } : { type: 'access.error', request: type, message: 'Unknown request.' }))
    })
  })
  await new Promise((resolve) => old.once('listening', resolve))
  writeCliAccess(garage, { port: (old.address() as { port: number }).port, token: 't', pid: process.pid })
  const t = fakeTailscale()
  for (const argv of [['server', 'expose', '--tailscale'], ['server', 'unexpose']]) {
    expect(await kothar(garage, argv, { tailscale: t.machine, platform: 'linux' })).toMatchObject({ code: 1, err: expect.stringContaining('older than this command') })
  }
  expect(t.calls).toEqual([])
})

it('finds the Linux main folder the core uses', () => {
  expect(garageOf({}, '/home/me', 'linux')).toBe('/home/me/.local/share/kothar')
  expect(garageOf({ XDG_DATA_HOME: '/data' }, '/home/me', 'linux')).toBe('/data/kothar')
  expect(garageOf({}, '/Users/me', 'darwin')).toBe('/Users/me/Library/Application Support/Kothar')
  expect(garageOf({ KOTHAR_GARAGE: '/g' }, '/home/me', 'linux')).toBe('/g')
})

it("finds a tailscale in ~/.local/bin, as the server does, when this shell's PATH lacks it", async () => {
  const home = tempDir()
  mkdirSync(join(home, '.local', 'bin'), { recursive: true })
  writeFileSync(join(home, '.local', 'bin', 'tailscale'), '#!/bin/sh\necho "mine $1"\n', { mode: 0o755 })
  const ran = await tailscaleRunner({ PATH: '/usr/bin:/bin' }, home).run('tailscale', ['version'], { cwd: home })
  expect(ran).toMatchObject({ code: 0, stdout: 'mine version\n' })
})

// The exact command the Mac runs over ssh, with kothar installed in ~/.local/bin as the installer puts it.
it('answers the Mac\'s exact pairing command, reading the name from stdin', async () => {
  const { garage, access } = await start()
  const home = tempDir()
  mkdirSync(join(home, '.local', 'bin'), { recursive: true })
  const cli = fileURLToPath(new URL('./main.ts', import.meta.url))
  writeFileSync(join(home, '.local', 'bin', 'kothar'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} "$@"\n`, { mode: 0o755 })
  const command = `k="$HOME/.local/bin/kothar"; [ -x "$k" ] || k=kothar; exec "$k" server pair --issue --json --name-stdin`
  const child = spawn('sh', ['-c', command], { env: { HOME: home, PATH: '/usr/bin:/bin', KOTHAR_GARAGE: garage }, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.on('data', (chunk) => (out += chunk))
  child.stderr.on('data', (chunk) => (err += chunk))
  // ssh may keep stdin open after the line: the command must not wait for it to close.
  child.stdin.write('{"name":"Mac over SSH"}\n')
  const code = await new Promise((resolve) => child.on('exit', resolve))
  child.stdin.destroy()
  expect(err).toBe('')
  expect(code).toBe(0)
  const issued = JSON.parse(out)
  expect(access.verify(issued.token)).toBe(issued.deviceId)
  expect(access.devices()[0]!.name).toBe('Mac over SSH')
})
