// A community extension that never gives the turn back as it starts: Kothar freezes once, then opens without it.
import { fork } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { openCore } from './core.ts'
import { NEVER_STARTED, noteStarting, startingFile, stuckExtensions } from './extension-starting.ts'
import { communityDir } from './installed-items.ts'
import { savedOn } from './main.ts'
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

// Kothar in a process of its own: starts, or freezes on the extension named, and is then force-quit.
async function freezeOn(garage: string, id: string) {
  const proc = fork(join(import.meta.dirname, 'extension-starting.child.ts'), [garage], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
  const exited = new Promise((resolve) => proc.once('exit', resolve))
  let started = false
  proc.on('message', () => (started = true))
  // Its note names it only while its code runs, and this one's never ends.
  await until(() => started || stuckExtensions(garage).at(-1) === id)
  proc.kill('SIGKILL')
  await exited
  expect(started).toBe(false)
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
    ['in onStart', { body: LOOPS }],
    ['as it is imported', { before: 'for (;;);' }],
  ])('%s: freezes one start, and the next opens with it off, saying why; the others run', async (_where, stuck) => {
    const garage = garageWith({ ok: { body: HEALTHY }, stuck })
    await freezeOn(garage, 'stuck')

    const t = await start(garage)
    expect(t.info('stuck')).toMatchObject({ enabled: false, community: { held: NEVER_STARTED } })
    expect(t.info('ok')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
    expect(t.core.startupProblems()).toEqual([
      'Extension stuck is off: it never finished starting last time, and Kothar froze. You can turn it on again in Settings → Extension stuck.',
    ])
    expect(existsSync(startingFile(garage))).toBe(false)

    // Off for good until the user says otherwise.
    await t.core.close(true)
    expect((await start(garage)).info('stuck').enabled).toBe(false)
  })

  it('runs again once fixed or turned on again', async () => {
    const garage = garageWith({ stuck: { body: HEALTHY } })
    noteStarting(garage, ['stuck'])
    const t = await start(garage)
    t.core.handle({ type: 'extension.setEnabled', extensionId: 'stuck', enabled: true }, () => {})
    expect(t.info('stuck')).toMatchObject({ enabled: true })
    expect(t.info('stuck').community).not.toHaveProperty('held')
    expect(t.core.startupProblems()).toEqual([])
    await t.core.close(true)
    expect((await start(garage)).info('stuck')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
  })

  it('two of them: each freezes one start, then both stay off', async () => {
    const garage = garageWith({ one: { before: 'for (;;);' }, two: { before: 'for (;;);' } })
    await freezeOn(garage, 'one')
    await freezeOn(garage, 'two')
    const t = await start(garage)
    expect([t.info('one').enabled, t.info('two').enabled]).toEqual([false, false])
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
