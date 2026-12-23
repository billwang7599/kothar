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
import { afterEach, expect, it } from 'vitest'
import { garageOf } from './client.ts'
import { run } from './commands.ts'
import { NAME_STDIN_LIMIT, SERVER_NOT_RUNNING, type ServerIo } from './server-commands.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const WINDOW_TOKEN = 'window-token-that-must-never-show'

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-server-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// A core with the CLI's file in its garage; with server, its front door open as `kothar server run` opens it.
async function start({ server = true } = {}) {
  const garage = tempDir()
  const core = openCore({ garage, adapters: [createFakeAdapter()], defaultEngine: 'fake', machine: sandboxingMachine })
  const access = server ? openRemoteAccess({ garage, app: '9.9.9', name: 'box' }) : undefined
  const cliToken = newCliToken()
  const http = await startServer({ core, port: 0, uiOrigin: 'http://localhost:4318', token: WINDOW_TOKEN, cliToken, ...(access && { access }) })
  const remove = writeCliAccess(garage, { port: http.port, token: cliToken, pid: process.pid })
  cleanups.push(async () => {
    remove()
    await http.close()
    await core.close()
  })
  return { garage, access: access as RemoteAccess, cliToken, port: http.port }
}

// A pretend tailscale: running, HTTPS on, and a Serve config that serve really changes.
const NAME = 'box.tail1234.ts.net'
function fakeTailscale() {
  const calls: string[][] = []
  let config: { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers: Record<string, { Proxy: string }> }> } = {}
  const machine: Pick<Machine, 'run'> = {
    run: async (_command, args) => {
      calls.push(args)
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
  return { machine, calls, addOldName }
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

it('finds the Linux main folder the core uses', () => {
  expect(garageOf({}, '/home/me', 'linux')).toBe('/home/me/.local/share/kothar')
  expect(garageOf({ XDG_DATA_HOME: '/data' }, '/home/me', 'linux')).toBe('/data/kothar')
  expect(garageOf({}, '/Users/me', 'darwin')).toBe('/Users/me/Library/Application Support/Kothar')
  expect(garageOf({ KOTHAR_GARAGE: '/g' }, '/home/me', 'linux')).toBe('/g')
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
