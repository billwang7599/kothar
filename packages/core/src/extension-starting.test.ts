// A community extension that never gives the turn back as it starts: Kothar freezes once, then opens without it.
import { fork } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { openCore } from './core.ts'
import { noteStarting, startingFile, stuckExtensions } from './extension-starting.ts'
import { approvalsFile } from './approvals.ts'
import { communityDir } from './installed-items.ts'
import { savedOn } from './main.ts'
import { startServer } from './server.ts'
import type { CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const HEALTHY = ', onStart() { globalThis.kotharStarted = [...(globalThis.kotharStarted ?? []), "ok"] }'
const LOOPS = ', onStart() { for (;;); }'

// A main folder with these extensions installed and on. body: what its default export holds; before: code run on import.
function garageWith(extensions: Record<string, { body?: string; before?: string }>) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-starting-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  for (const [id, { body = '', before = '' }] of Object.entries(extensions)) {
    const dir = join(communityDir(garage), id)
    mkdirSync(dir, { recursive: true })
    const about = { id, name: `Extension ${id}`, version: '1.0.0', author: 'Someone', description: 'Does a thing.', api: 1, uses: ['events'] }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(about))
    writeFileSync(join(dir, 'main.mjs'), `${before}\nexport default { id: '${id}', name: 'Extension ${id}', description: '', enabledByDefault: false${body} }\n`)
    writeFileSync(join(dir, 'installed.json'), JSON.stringify({ source: 'local', path: dir, version: '1.0.0', installedAt: '', sha256: {} }))
  }
  const on = Object.fromEntries(Object.keys(extensions).map((id) => [id, { enabled: true }]))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: on }))
  return garage
}

// Kothar in a process of its own: starts, or freezes on the extension named, and is then force-quit. where: the code of
// it that never ends.
async function freezeOn(garage: string, id: string, where: 'import' | 'onStart' = 'import') {
  const proc = fork(join(import.meta.dirname, 'extension-starting.child.ts'), [garage], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  const exited = new Promise((resolve) => proc.once('exit', resolve))
  const said: unknown[] = []
  proc.on('message', (message) => said.push(message))
  // Its note names it only while its code runs. One that loops in onStart is named during its import too, which ends: a
  // quit between the two leaves no note, so wait until every import is over.
  const reached = () => where === 'import' || said.includes('imported')
  await until(() => said.includes('started') || (reached() && stuckExtensions(garage).at(-1) === id))
  proc.kill('SIGKILL')
  await exited
  expect(said).not.toContain('started')
  // Without its note, the next start would run its endless loop in this process, and hang the tests.
  expect(stuckExtensions(garage)).toContain(id)
}

// Kothar in a process of its own, already open, freezes on this extension as it's turned on, and is then force-quit.
// frozen: true once its endless code runs.
async function freezeTurningOn(garage: string, id: string, frozen: () => boolean) {
  const proc = fork(join(import.meta.dirname, 'extension-starting.child.ts'), [garage, id], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  const exited = new Promise((resolve) => proc.once('exit', resolve))
  await until(() => frozen() && stuckExtensions(garage).includes(id))
  proc.kill('SIGKILL')
  await exited
  expect(stuckExtensions(garage)).toEqual([id])
}

async function start(garage: string) {
  const community = await loadCommunityExtensions(garage, (id) => savedOn(garage, id))
  const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [], community })
  cleanups.push(() => core.close(true))
  core.setWorkFolder(join(garage, 'work'))
  await core.refreshEngines()
  const info = (id: string) => core.extensions().find((e) => e.id === id)!
  return { core, info }
}

describe('an extension that never finishes starting', () => {
  it.each([
    ['in onStart', 'onStart', { body: LOOPS }],
    ['as it is imported', 'import', { before: 'for (;;);' }],
  ] as const)('%s: freezes one start, and the next opens with it off, saying why; the others run', async (_name, where, stuck) => {
    const garage = garageWith({ ok: { body: HEALTHY }, stuck })
    await freezeOn(garage, 'stuck', where)

    const t = await start(garage)
    expect(t.info('stuck')).toMatchObject({ enabled: false, community: { froze: true } })
    expect(t.info('stuck').community).not.toHaveProperty('held')
    expect(t.info('ok')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
    expect(t.core.startupNotices()).toEqual(['Extension stuck is off: it froze Kothar last time it started. Turn it on again in Settings.'])
    expect(existsSync(startingFile(garage))).toBe(false)

    // Off for good until the user says otherwise, and every later start still knows why, without telling them again.
    await t.core.close(true)
    for (let n = 0; n < 2; n++) {
      const later = await start(garage)
      expect(later.info('stuck')).toMatchObject({ enabled: false, community: { froze: true } })
      expect(later.core.startupNotices()).toEqual([])
      await later.core.close(true)
    }
  })

  it('runs again once fixed or turned on again', async () => {
    const garage = garageWith({ stuck: { body: HEALTHY } })
    noteStarting(garage, ['stuck'])
    const t = await start(garage)
    t.core.handle({ type: 'extension.setEnabled', extensionId: 'stuck', enabled: true }, () => {})
    expect(t.info('stuck')).toMatchObject({ enabled: true })
    expect(t.info('stuck').community).not.toHaveProperty('froze')
    expect(t.core.startupNotices()).toEqual([])
    await t.core.close(true)
    const next = await start(garage)
    expect(next.info('stuck')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
    // Off by the user's own switch now, which needs no reason.
    next.core.handle({ type: 'extension.setEnabled', extensionId: 'stuck', enabled: false }, () => {})
    await next.core.close(true)
    expect((await start(garage)).info('stuck').community).not.toHaveProperty('froze')
  })

  it('two of them: each freezes one start, then both stay off', async () => {
    const garage = garageWith({ one: { before: 'for (;;);' }, two: { before: 'for (;;);' } })
    await freezeOn(garage, 'one')
    await freezeOn(garage, 'two')
    const t = await start(garage)
    expect([t.info('one').enabled, t.info('two').enabled]).toEqual([false, false])
  })
})

describe('an extension that never finishes starting as it is turned on, with Kothar already open', () => {
  const switchOff = (garage: string, id: string) => {
    const file = join(garage, 'settings.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...saved, extensions: { ...saved.extensions, [id]: { enabled: false } } }))
  }
  it.each([
    ['as it is imported', { before: 'for (;;);' }],
    ['in onStart', { body: ", onStart({ host }) { host.storage.write('here', ''); for (;;); }" }],
  ] as const)('%s: the next start opens with it off, saying why, and the others run', async (where, stuck) => {
    const garage = garageWith({ ok: { body: HEALTHY }, stuck })
    switchOff(garage, 'stuck')
    const here = join(garage, 'extensions', 'stuck', 'here')
    await freezeTurningOn(garage, 'stuck', () => where === 'as it is imported' || existsSync(here))

    const t = await start(garage)
    expect(t.info('stuck')).toMatchObject({ enabled: false, community: { froze: true } })
    expect(t.info('ok')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
    expect(t.core.startupNotices()).toEqual(['Extension stuck is off: it froze Kothar last time it started. Turn it on again in Settings.'])
  })
})

describe('why it is off', () => {
  // Left off by one start, then closed: what a later start finds.
  async function leftOff() {
    const garage = garageWith({ stuck: { body: HEALTHY } })
    await (await start(garage)).core.close(true)
    noteStarting(garage, ['stuck'])
    await (await start(garage)).core.close(true)
    const edit = (name: string, change: (text: string) => string) => {
      const file = join(communityDir(garage), 'stuck', name)
      writeFileSync(file, change(readFileSync(file, 'utf8')))
    }
    return { garage, edit, newVersion: () => edit('manifest.json', (text) => text.replace('"1.0.0"', '"1.1.0"')) }
  }

  it('says its files changed too, once they have, and nothing once it is another version', async () => {
    const { garage, edit, newVersion } = await leftOff()
    edit('main.mjs', (text) => `${text}// edited\n`)
    const edited = await start(garage)
    expect(edited.info('stuck').community).toMatchObject({ froze: true, held: 'its files changed since you turned on 1.0.0' })
    await edited.core.close(true)
    newVersion()
    const updated = (await start(garage)).info('stuck')
    expect(updated).toMatchObject({ enabled: false, community: { version: '1.1.0' } })
    expect(updated.community).not.toHaveProperty('froze')
    expect(updated.community).not.toHaveProperty('held')
  })

  it('goes as another version is installed while Kothar runs, and stays for the same one', async () => {
    const { garage } = await leftOff()
    const t = await start(garage)
    const from = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-starting-from-')))
    cleanups.push(() => rmSync(from, { recursive: true, force: true }))
    const install = (version: string) => {
      for (const name of ['manifest.json', 'main.mjs']) {
        writeFileSync(join(from, name), readFileSync(join(communityDir(garage), 'stuck', name), 'utf8').replace(/"version":"[^"]+"/, `"version":"${version}"`))
      }
      const replies: CoreMessage[] = []
      t.core.handle({ type: 'market.installLocal', path: from }, (reply) => replies.push(reply))
      expect(replies.at(-1)).toMatchObject({ type: 'market.localInstalled', ids: ['stuck'] })
      expect(t.info('stuck').community!.version).toBe(version)
    }
    install('1.0.0')
    expect(t.info('stuck').community).toMatchObject({ froze: true })
    install('1.1.0')
    expect(t.info('stuck').community).not.toHaveProperty('froze')
  })

  it('goes with the extension when it is uninstalled', async () => {
    const { garage } = await leftOff()
    expect(JSON.parse(readFileSync(approvalsFile(garage), 'utf8'))).toMatchObject({ stuck: { version: '1.0.0', froze: true } })
    const t = await start(garage)
    t.core.handle({ type: 'market.uninstall', kind: 'extension', id: 'stuck' }, () => {})
    expect(JSON.parse(readFileSync(approvalsFile(garage), 'utf8'))).toEqual({})
  })

  it('is told once per run, to the first window that opens, and never to the CLI', async () => {
    const garage = garageWith({ stuck: { body: HEALTHY } })
    noteStarting(garage, ['stuck'])
    const { core } = await start(garage)
    const origin = 'http://localhost:4318'
    const server = await startServer({ core, port: 0, uiOrigin: origin, token: 'window-token-0123456789', cliToken: 'cli-token-0123456789' })
    cleanups.push(() => server.close())
    // What a client that connects is told: everything up to the answer to its own first message.
    const told = async (token: string, headers: { origin?: string }) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/?token=${token}`, headers)
      const messages: CoreMessage[] = []
      socket.on('message', (data) => messages.push(JSON.parse(String(data))))
      await new Promise((resolve) => socket.once('open', resolve))
      socket.send(JSON.stringify({ type: 'access.ping' }))
      await until(() => messages.some((m) => (m.type as string) === 'access.pong'))
      socket.terminate()
      return messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
    }
    const notice = 'Extension stuck is off: it froze Kothar last time it started. Turn it on again in Settings.'
    expect(await told('cli-token-0123456789', {})).toEqual([])
    expect(await told('window-token-0123456789', { origin })).toEqual([notice])
    expect(await told('window-token-0123456789', { origin })).toEqual([])
  })
})

describe('a healthy extension stays on', () => {
  it('through starts, a normal quit, and one that throws as it starts', async () => {
    const garage = garageWith({ ok: { body: HEALTHY }, throws: { body: ', onStart() { throw new Error("boom") }' }, broken: { before: 'throw new Error("boom")' } })
    for (let n = 0; n < 2; n++) {
      const t = await start(garage)
      expect(existsSync(startingFile(garage))).toBe(false)
      for (const id of ['ok', 'throws', 'broken']) expect(t.info(id).enabled).toBe(true)
      await t.core.close(true)
    }
  })

  it('when the user quits while it is still being imported, unless that has taken long', async () => {
    const waits = { before: 'await new Promise((resolve) => (globalThis.kotharGoOn = resolve))' }
    for (const [took, left] of [[100, []], [60_000, ['slow']]] as const) {
      const garage = garageWith({ slow: waits })
      let at = Date.parse('2026-01-01T00:00:00.000Z')
      const quit = new AbortController()
      const loading = loadCommunityExtensions(garage, () => true, () => true, { now: () => new Date(at), quit: quit.signal })
      const go = globalThis as { kotharGoOn?: () => void }
      await until(() => go.kotharGoOn !== undefined)
      expect(stuckExtensions(garage)).toEqual(['slow'])
      at += took
      quit.abort()
      expect(stuckExtensions(garage)).toEqual(left)
      go.kotharGoOn!()
      delete go.kotharGoOn
      await loading
    }
  })

  it.each([['damaged', '{"ids": ["o'], ['empty', ''], ['something else', '{"ids": 4}']])('with a note that is %s', async (_what, text) => {
    const garage = garageWith({ ok: { body: HEALTHY } })
    writeFileSync(startingFile(garage), text)
    expect((await start(garage)).info('ok')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
  })

  it.skipIf(process.getuid?.() === 0)('when the note can be neither written nor read', async () => {
    const garage = garageWith({ ok: { body: HEALTHY } })
    await (await start(garage)).core.close(true)
    // A folder stands where the note goes.
    mkdirSync(join(startingFile(garage), 'in the way'), { recursive: true })
    chmodSync(communityDir(garage), 0o555)
    try {
      expect((await start(garage)).info('ok')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
    } finally {
      chmodSync(communityDir(garage), 0o755)
    }
    expect(readFileSync(join(garage, 'settings.json'), 'utf8')).toContain('"enabled": true')
  })
})
