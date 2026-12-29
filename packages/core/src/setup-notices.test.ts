// What the user is told about an extension's extra download (setup-notices.ts): asked once when they turn it on, and a
// card in the Inbox while it's missing. Fake engine and fake downloads only.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { openCore } from './core.ts'
import type { Settings } from './settings-type.ts'
import { failureWords, openSetupNotices } from './setup-notices.ts'
import type { ClientMessage, CoreMessage, SetupNotice } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const tempGarage = () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-setups-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  return garage
}

type Ended = (error?: string) => void
/** A program on a pretend disk, and the extension that downloads it. A download ends when the test says. */
function program(id: string, installed = false, parts: Partial<Extension> = {}) {
  const disk = { installed, checks: 0, downloads: 0, aborted: false, end: ((): void => {}) as Ended, report: (_: { text?: string; progress?: number }) => {}, host: undefined as unknown as ExtensionHost, holdCheck: undefined as Promise<void> | undefined }
  const extension: Extension = {
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    description: '',
    enabledByDefault: false,
    setup: {
      description: `For videos: ${id}-dl, about 40 MB.`,
      summary: `${id}-dl, about 40 MB`,
      async check(_run, _values, { host }) {
        disk.host = host
        disk.checks++
        await disk.holdCheck
        return { ready: disk.installed }
      },
      install: (_run, report) =>
        new Promise<void>((resolve, reject) => {
          disk.downloads++
          disk.report = report
          disk.end = (error) => {
            if (error) return reject(new Error(error))
            disk.installed = true
            resolve()
          }
        }),
    },
    ...parts,
  }
  return { disk, extension }
}

function open(garage: string, extensions: Extension[], now?: () => Date) {
  const adapter = createFakeAdapter([], 0)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions, ...(now && { now }) })
  let closed = false
  const close = async () => {
    if (!closed) await core.close(true)
    closed = true
  }
  cleanups.push(close)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  const info = (id: string) => core.extensions().find((e) => e.id === id)!
  const checked = (id: string) => until(() => !['checking', 'installing'].includes(info(id).setup!.status))
  return {
    core,
    close,
    messages,
    info,
    checked,
    handle,
    // Without its line, which has a test of its own.
    notice: (id: string): Omit<SetupNotice, 'line'> | undefined => {
      const { line: _, ...rest } = info(id).setupNotice ?? {}
      return info(id).setupNotice && (rest as Omit<SetupNotice, 'line'>)
    },
    turn: (id: string, enabled: boolean) => handle({ type: 'extension.setEnabled', extensionId: id, enabled }),
    send: (type: 'extension.install' | 'extension.cancelInstall' | 'extension.setup.notNow' | 'extension.setup.seen', id: string) => handle({ type, extensionId: id }),
  }
}
const savedNotices = (garage: string) => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).setupNotices

describe('turning an extension on', () => {
  it('asks once its check finds something missing, never while checking', async () => {
    const { disk, extension } = program('clips')
    let release = () => {}
    disk.holdCheck = new Promise((resolve) => (release = resolve))
    const t = open(tempGarage(), [extension])
    t.turn('clips', true)
    await until(() => disk.checks === 1)
    expect(t.notice('clips')).toBeUndefined()
    release()
    await t.checked('clips')
    expect(t.info('clips').setup).toMatchObject({ status: 'missing', summary: 'clips-dl, about 40 MB' })
    expect(t.notice('clips')).toEqual({ why: 'missing', ask: true })
    expect(disk.downloads).toBe(0)
    // No message on the way said anything was missing before the check ended.
    const early = t.messages.filter((m) => m.type === 'extension.updated' && m.extension.setup?.status === 'checking' && m.extension.setupNotice)
    expect(early).toEqual([])
  })

  it('says nothing when the program is there', async () => {
    const garage = tempGarage()
    const { extension } = program('clips', true)
    const t = open(garage, [extension])
    t.turn('clips', true)
    await t.checked('clips')
    expect(t.info('clips').setup!.status).toBe('ready')
    expect(t.notice('clips')).toBeUndefined()
    expect(savedNotices(garage)).toBeUndefined()
  })

  it('asks only the first time: ignored, the next start shows the card alone', async () => {
    const garage = tempGarage()
    const first = open(garage, [program('clips').extension])
    first.turn('clips', true)
    await first.checked('clips')
    await first.close()
    const again = open(garage, [program('clips').extension])
    expect(again.notice('clips')).toBeUndefined()
    await again.checked('clips')
    expect(again.notice('clips')).toEqual({ why: 'missing', unseen: true })
  })

  it('stops asking once the Inbox showed the card, which stays', async () => {
    const t = open(tempGarage(), [program('clips').extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.send('extension.setup.seen', 'clips')
    expect(t.notice('clips')).toEqual({ why: 'missing' })
    const sent = t.messages.length
    t.send('extension.setup.seen', 'clips')
    expect(t.messages.length).toBe(sent)
  })

  it('asks about none of several turned on together, and lists each', async () => {
    const [a, b, c] = [program('clips'), program('sounds'), program('maps', true)]
    let release = () => {}
    b.disk.holdCheck = new Promise((resolve) => (release = resolve))
    const t = open(tempGarage(), [a.extension, b.extension, c.extension])
    for (const id of ['clips', 'sounds', 'maps']) t.turn(id, true)
    await t.checked('clips')
    // Another one just turned on is still being checked, so it waits to see whether there's one to ask about or more.
    expect(t.notice('clips')).toEqual({ why: 'missing', unseen: true })
    release()
    await t.checked('sounds')
    await t.checked('maps')
    expect(t.notice('clips')).toEqual({ why: 'missing', unseen: true })
    expect(t.notice('sounds')).toEqual({ why: 'missing', unseen: true })
    expect(t.notice('maps')).toBeUndefined()
  })

  it('asks about the one that lacks something once the others turned on with it are ready or off', async () => {
    for (const other of ['ready', 'off'] as const) {
      const [a, b] = [program('clips'), program('sounds', true)]
      let release = () => {}
      b.disk.holdCheck = new Promise((resolve) => (release = resolve))
      const t = open(tempGarage(), [a.extension, b.extension])
      t.turn('clips', true)
      t.turn('sounds', true)
      await t.checked('clips')
      if (other === 'off') t.turn('sounds', false)
      release()
      await until(() => t.notice('clips')?.ask === true)
      expect(t.messages.findLast((m) => m.type === 'extension.updated' && m.extension.id === 'clips')).toMatchObject({ extension: { setupNotice: { ask: true } } })
    }
  })

  it('asks about one at a time: the one turned on last', async () => {
    const t = open(tempGarage(), [program('clips').extension, program('sounds').extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.turn('sounds', true)
    await t.checked('sounds')
    expect(t.notice('sounds')).toMatchObject({ ask: true })
    expect(t.notice('clips')).toEqual({ why: 'missing', unseen: true })
    expect(t.messages.findLast((m) => m.type === 'extension.updated' && m.extension.id === 'clips')).not.toHaveProperty('extension.setupNotice.ask')
  })
})

describe('a community extension that loads at the next start', () => {
  const install = (garage: string, id: string, uses: string[], main: string) => {
    const dir = join(garage, 'community', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, name: id, version: '1.0.0', author: 'Someone', description: 'Does a thing.', api: 1, uses }))
    writeFileSync(join(dir, 'main.mjs'), main)
    writeFileSync(join(dir, 'installed.json'), JSON.stringify({ source: 'marketplace', repo: `someone/${id}`, tag: 'v1', version: '1.0.0', installedAt: '', sha256: {} }))
  }
  const openWith = async (garage: string, on: string[]) => {
    const isOn = (id: string) => on.includes(id)
    const adapter = createFakeAdapter([], 0)
    const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [], community: await loadCommunityExtensions(garage, isOn) })
    cleanups.push(() => core.close(true))
    return core
  }

  it('asks after that start, and keeps nothing for one with no setup', async () => {
    const garage = tempGarage()
    install(garage, 'loader', ['setup'], `export default { id: 'loader', name: 'loader', description: '', enabledByDefault: false, setup: { description: 'Needs a tool.', check: async () => ({ ready: false }), install: async () => {} } }`)
    install(garage, 'plain', ['commands'], `export default { id: 'plain', name: 'plain', description: '', enabledByDefault: false }`)
    const before = await openWith(garage, [])
    const handle = (m: ClientMessage) => before.handle(m, () => {})
    handle({ type: 'communityExtensions.setEnabled', enabled: true })
    for (const extensionId of ['loader', 'plain']) handle({ type: 'extension.setEnabled', extensionId, enabled: true })
    // Kothar can't know what it needs before it loads: its manifest only says it installs something.
    expect(before.extensions().find((e) => e.id === 'loader')).not.toHaveProperty('setupNotice')
    expect(savedNotices(garage)).toEqual({ loader: { turnedOn: true } })
    await before.close(true)

    const after = await openWith(garage, ['loader', 'plain'])
    await until(() => after.extensions().find((e) => e.id === 'loader')?.setupNotice !== undefined)
    expect(after.extensions().find((e) => e.id === 'loader')!.setupNotice).toMatchObject({ why: 'missing', ask: true })
    expect(savedNotices(garage)).toBeUndefined()

    after.handle({ type: 'extension.setup.notNow', extensionId: 'loader' }, () => {})
    expect(savedNotices(garage)).toHaveProperty('loader')
    after.handle({ type: 'market.uninstall', kind: 'extension', id: 'loader' }, () => {})
    expect(savedNotices(garage)).toEqual({})
  })
})

describe('Not now', () => {
  it('hides the card over a restart, until an agent needs it, and then without a mark', async () => {
    const garage = tempGarage()
    const first = open(garage, [program('clips').extension])
    first.turn('clips', true)
    await first.checked('clips')
    first.send('extension.setup.notNow', 'clips')
    expect(first.notice('clips')).toBeUndefined()
    await first.close()

    const { disk, extension } = program('clips')
    const t = open(garage, [extension])
    await t.checked('clips')
    expect(t.notice('clips')).toBeUndefined()
    disk.host.setupNeeded!({ reason: 'missing', message: '  An agent tried to\nread a video. ' })
    await until(() => t.notice('clips') !== undefined)
    expect(t.notice('clips')).toEqual({ why: 'missing', needed: 'An agent tried to read a video.' })
    // It checked first, and never took a ready setup's servers away to do so.
    expect(disk.checks).toBe(2)
    // Needing it again while the card says so changes nothing and checks nothing.
    const sent = t.messages.length
    for (let i = 0; i < 5; i++) disk.host.setupNeeded!({ reason: 'missing' })
    expect(disk.checks).toBe(2)
    expect(t.messages.length).toBe(sent)
    // The card is still there after another restart, and Not now hides it again.
    await t.close()
    const later = open(garage, [program('clips').extension])
    await later.checked('clips')
    expect(later.notice('clips')).toEqual({ why: 'missing', needed: 'An agent tried to read a video.' })
    later.send('extension.setup.notNow', 'clips')
    expect(later.notice('clips')).toBeUndefined()
  })

  it('is forgotten once the program is there', async () => {
    const garage = tempGarage()
    const t = open(garage, [program('clips').extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.send('extension.setup.notNow', 'clips')
    await t.close()
    const ready = open(garage, [program('clips', true).extension])
    await ready.checked('clips')
    expect(savedNotices(garage)).toBeUndefined()
    await ready.close()
    // Deleted since: news again.
    const deleted = open(garage, [program('clips').extension])
    await deleted.checked('clips')
    expect(deleted.notice('clips')).toEqual({ why: 'missing', unseen: true })
  })

  it('is asked again when the user turns the extension off and on', async () => {
    const t = open(tempGarage(), [program('clips').extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.send('extension.setup.notNow', 'clips')
    t.turn('clips', false)
    t.turn('clips', true)
    await until(() => t.notice('clips')?.ask === true)
  })
})

describe('an agent needing it', () => {
  it('finds a program deleted since it was installed', async () => {
    const { disk, extension } = program('clips', true)
    const t = open(tempGarage(), [extension])
    t.turn('clips', true)
    await t.checked('clips')
    disk.installed = false
    disk.host.setupNeeded!({ reason: 'missing' })
    // The check runs behind what shows, so the extension isn't put aside as "checking" meanwhile.
    expect(t.info('clips').setup!.status).toBe('ready')
    await until(() => t.info('clips').setup!.status === 'missing')
    expect(t.notice('clips')).toEqual({ why: 'missing', needed: 'An agent needed it.', unseen: true })
  })

  it('shows nothing when the check finds it after all', async () => {
    const { disk, extension } = program('clips', true)
    const t = open(tempGarage(), [extension])
    t.turn('clips', true)
    await t.checked('clips')
    disk.host.setupNeeded!({ reason: 'missing' })
    disk.host.setupNeeded!({ reason: 'missing' })
    await until(() => disk.checks === 2)
    await until(() => t.messages.filter((m) => m.type === 'extension.updated' && m.extension.setup?.status === 'ready').length === 2)
    expect(t.notice('clips')).toBeUndefined()
  })

  it('is refused for a reason Kothar does not know, or an extension with no setup, and ignored while off', async () => {
    let host: ExtensionHost | undefined
    const plain: Extension = { id: 'plain', name: 'Plain', description: '', enabledByDefault: true, settingsView: { render: (context) => ((host = context.host), { type: 'divider' }) } }
    const { disk, extension } = program('clips')
    const t = open(tempGarage(), [plain, extension])
    t.info('plain')
    expect(() => host!.setupNeeded!({ reason: 'missing' })).toThrow('Plain has no setup')
    t.turn('clips', true)
    await t.checked('clips')
    expect(() => disk.host.setupNeeded!({ reason: 'broken' as 'missing' })).toThrow('takes a reason')
    t.turn('clips', false)
    disk.host.setupNeeded!({ reason: 'missing' })
    expect(disk.checks).toBe(1)
  })
})

describe('downloading', () => {
  it('keeps the card with its progress, then takes it away once ready', async () => {
    const { disk, extension } = program('clips')
    const t = open(tempGarage(), [extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.send('extension.install', 'clips')
    expect(t.notice('clips')).toEqual({ why: 'missing' })
    disk.report({ text: 'Downloading clips-dl: 20 MB of 40 MB', progress: 0.5 })
    expect(t.info('clips').setup).toMatchObject({ status: 'installing', progress: 0.5, progressText: 'Downloading clips-dl: 20 MB of 40 MB' })
    // Not now has nothing to hide while it downloads: Cancel is what stops it.
    t.send('extension.setup.notNow', 'clips')
    expect(t.notice('clips')).toEqual({ why: 'missing' })
    disk.end()
    await until(() => t.info('clips').setup!.status === 'ready')
    expect(t.notice('clips')).toBeUndefined()
  })

  it('keeps the card when it fails, with why and a mark, and tries again', async () => {
    const { disk, extension } = program('clips')
    const t = open(tempGarage(), [extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.send('extension.install', 'clips')
    disk.end('The disk is full')
    await t.checked('clips')
    expect(t.info('clips').setup!.error).toBe('The disk is full')
    expect(t.notice('clips')).toEqual({ why: 'missing', failed: true, unseen: true })
    t.send('extension.install', 'clips')
    expect(t.notice('clips')).toEqual({ why: 'missing' })
    expect(t.info('clips').setup).not.toHaveProperty('error')
    disk.end()
    await until(() => t.info('clips').setup!.status === 'ready')
    expect(t.notice('clips')).toBeUndefined()
  })

  it('keeps the card when cancelled, as it was before, with nothing failed', async () => {
    const { disk, extension } = program('clips')
    const t = open(tempGarage(), [extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.send('extension.install', 'clips')
    t.send('extension.cancelInstall', 'clips')
    // Progress that comes after Cancel isn't shown.
    disk.report({ progress: 0.9 })
    expect(t.info('clips').setup!.progress).toBeUndefined()
    disk.end('Cancelled')
    await t.checked('clips')
    expect(t.notice('clips')).toEqual({ why: 'missing' })
    expect(t.info('clips').setup).not.toHaveProperty('error')
  })

  it('treats an install that throws at once as a failed one', async () => {
    const { extension } = program('clips')
    const broken: Extension = { ...extension, setup: { ...extension.setup!, install: () => { throw new Error('No network') } } }
    const t = open(tempGarage(), [broken])
    t.turn('clips', true)
    await t.checked('clips')
    t.send('extension.install', 'clips')
    await until(() => t.notice('clips')?.failed === true)
    expect(t.info('clips').setup!.error).toBe('No network')
  })

  it('leaves the others alone when one fails', async () => {
    const [a, b] = [program('clips'), program('sounds')]
    const t = open(tempGarage(), [a.extension, b.extension])
    for (const id of ['clips', 'sounds']) t.turn(id, true)
    await t.checked('clips')
    await t.checked('sounds')
    t.send('extension.install', 'clips')
    t.send('extension.install', 'sounds')
    a.disk.end('Blocked')
    await until(() => t.notice('clips')?.failed === true)
    expect(t.info('sounds').setup!.status).toBe('installing')
    b.disk.end()
    await until(() => t.info('sounds').setup!.status === 'ready')
    expect(t.notice('sounds')).toBeUndefined()
    expect(t.notice('clips')).toMatchObject({ failed: true })
  })
})

describe('turning an extension off', () => {
  it('takes its card away', async () => {
    const t = open(tempGarage(), [program('clips').extension])
    t.turn('clips', true)
    await t.checked('clips')
    t.turn('clips', false)
    expect(t.notice('clips')).toBeUndefined()
    expect(t.messages.findLast((m) => m.type === 'extension.updated')).not.toHaveProperty('extension.setupNotice')
  })

  it('stops its download, and what comes of it says nothing', async () => {
    const { disk, extension } = program('clips')
    let signal: AbortSignal | undefined
    const machine = { ...sandboxingMachine, run: async (_c: string, _a: string[], options: { signal?: AbortSignal }) => ((signal = options.signal), { code: 0, stdout: '', stderr: '' }) }
    const watched: Extension = { ...extension, setup: { ...extension.setup!, install: async (run, report, values, context) => (await run('curl', []), extension.setup!.install(run, report, values, context)) } }
    const adapter = createFakeAdapter([], 0)
    const core = openCore({ garage: tempGarage(), adapters: [adapter], defaultEngine: adapter.id, machine, extensions: [watched] })
    cleanups.push(() => core.close(true))
    const handle = (m: ClientMessage) => core.handle(m, () => {})
    const info = () => core.extensions()[0]!
    handle({ type: 'extension.setEnabled', extensionId: 'clips', enabled: true })
    await until(() => info().setupNotice !== undefined)
    handle({ type: 'extension.install', extensionId: 'clips' })
    await until(() => disk.downloads === 1)
    handle({ type: 'extension.setEnabled', extensionId: 'clips', enabled: false })
    expect(signal!.aborted).toBe(true)
    const sent: CoreMessage[] = []
    core.onMessage((m) => sent.push(m))
    disk.end('Cancelled')
    await Promise.resolve().then(() => {}).then(() => {}).then(() => {})
    expect(sent.filter((m) => m.type === 'extension.updated')).toEqual([])
    // On again, it's checked and can be downloaded as if new.
    handle({ type: 'extension.setEnabled', extensionId: 'clips', enabled: true })
    await until(() => info().setupNotice?.ask === true)
    handle({ type: 'extension.install', extensionId: 'clips' })
    await until(() => disk.downloads === 2)
  })
})

describe('a download that may be out of date', () => {
  const REPORT = { reason: 'outdated', name: 'clips-dl', message: 'YouTube refused it.' } as const
  const CARD = { why: 'outdated', needed: 'YouTube refused it.' }
  /** One that's installed and on, with an update step, and a clock the test moves. */
  async function stale(garage = tempGarage(), update = true) {
    const clock = { at: Date.parse('2026-12-29T12:00:00.000Z') }
    const { disk, extension } = program('clips', true)
    const updates: string[] = []
    const setup = { ...extension.setup!, ...(update && { update: (...args: Parameters<NonNullable<Extension['setup']>['install']>) => (updates.push('update'), extension.setup!.install(...args)) }) }
    const servers: Extension = { ...extension, setup }
    const t = open(garage, [servers], () => new Date(clock.at))
    if (!t.info('clips').enabled) t.turn('clips', true)
    await t.checked('clips')
    return { ...t, disk, updates, clock }
  }

  it('shows a card only once the extension says it failed, over a restart too, with no check and no download', async () => {
    const garage = tempGarage()
    const t = await stale(garage)
    expect(t.notice('clips')).toBeUndefined()
    t.disk.host.setupNeeded!(REPORT)
    expect(t.notice('clips')).toEqual({ ...CARD, unseen: true })
    expect(t.info('clips').setup!.status).toBe('ready')
    const sent = t.messages.length
    t.disk.host.setupNeeded!(REPORT)
    expect(t.messages.length).toBe(sent)
    expect([t.disk.checks, t.disk.downloads]).toEqual([1, 0])
    await t.close()
    const again = await stale(garage)
    expect(again.notice('clips')).toEqual({ ...CARD, unseen: true })
  })

  it('updates with its own step, staying ready meanwhile, and is not asked again for a day', async () => {
    const t = await stale()
    t.disk.host.setupNeeded!(REPORT)
    const before = t.messages.length
    t.send('extension.install', 'clips')
    expect(t.updates).toEqual(['update'])
    expect(t.info('clips').setup!.status).toBe('installing')
    expect(() => t.send('extension.install', 'clips')).toThrow('already installing')
    // Said again while it updates: nothing new.
    t.disk.host.setupNeeded!(REPORT)
    t.disk.end()
    await t.checked('clips')
    expect(t.notice('clips')).toBeUndefined()
    // No "checking" on the way, which would put its servers aside.
    expect(t.messages.slice(before).filter((m) => m.type === 'extension.updated' && m.extension.setup?.status === 'checking')).toEqual([])
    t.clock.at += 23 * 3_600_000
    t.disk.host.setupNeeded!(REPORT)
    expect(t.notice('clips')).toBeUndefined()
    t.clock.at += 2 * 3_600_000
    t.disk.host.setupNeeded!(REPORT)
    expect(t.notice('clips')).toMatchObject(CARD)
  })

  it('runs install when it has no update step', async () => {
    const t = await stale(undefined, false)
    t.disk.host.setupNeeded!({ reason: 'outdated' })
    expect(t.notice('clips')).toEqual({ why: 'outdated', needed: 'It failed for an agent.', unseen: true })
    t.send('extension.install', 'clips')
    expect(t.disk.downloads).toBe(1)
    t.disk.end()
    await until(() => t.notice('clips') === undefined)
  })

  it('keeps the card when the update fails or is cancelled, still ready', async () => {
    const t = await stale()
    t.disk.host.setupNeeded!(REPORT)
    t.send('extension.install', 'clips')
    t.disk.end('GitHub is down')
    await t.checked('clips')
    expect(t.info('clips').setup).toMatchObject({ status: 'ready', error: 'GitHub is down' })
    expect(t.notice('clips')).toEqual({ ...CARD, failed: true, unseen: true })
    t.send('extension.install', 'clips')
    t.send('extension.cancelInstall', 'clips')
    t.disk.end('Cancelled')
    await t.checked('clips')
    expect(t.notice('clips')).toEqual(CARD)
    expect(t.info('clips').setup).not.toHaveProperty('error')
  })

  it('hides on Not now, over a restart, until it fails for an agent again, without a mark', async () => {
    const garage = tempGarage()
    const t = await stale(garage)
    t.disk.host.setupNeeded!(REPORT)
    t.send('extension.setup.notNow', 'clips')
    expect(t.notice('clips')).toBeUndefined()
    await t.close()
    const again = await stale(garage)
    expect(again.notice('clips')).toBeUndefined()
    again.disk.host.setupNeeded!(REPORT)
    expect(again.notice('clips')).toEqual(CARD)
  })

  it('gives way to a program that is gone, which is the bigger problem', async () => {
    const t = await stale()
    t.disk.host.setupNeeded!(REPORT)
    t.disk.installed = false
    t.disk.host.setupNeeded!({ reason: 'missing' })
    await until(() => t.notice('clips')?.why === 'missing')
    t.disk.host.setupNeeded!(REPORT)
    expect(t.notice('clips')).toMatchObject({ why: 'missing' })
    expect(t.info('clips').setup!.status).toBe('missing')
  })

  it('stops the update when the extension is turned off, and still says so once it is on again', async () => {
    const t = await stale()
    t.disk.host.setupNeeded!(REPORT)
    t.send('extension.install', 'clips')
    t.turn('clips', false)
    expect(t.notice('clips')).toBeUndefined()
    t.disk.end('Cancelled')
    t.turn('clips', true)
    await until(() => t.notice('clips')?.why === 'outdated')
    expect(t.notice('clips')).not.toHaveProperty('ask')
  })
})

it('says why a download failed in plain words, and keeps the extension’s own', () => {
  expect(failureWords('fetch failed')).toContain('Check this computer')
  expect(failureWords('ENOSPC: no space left on device, write')).toContain("isn't enough room")
  expect(failureWords('Building needs a C++ compiler')).toBe('Building needs a C++ compiler')
  expect(failureWords(' ')).toBe("The download didn't finish.")
})

it('a card says in one line what is needed, what may be out of date, or that a download failed', () => {
  const notices = openSetupNotices({ settings: {} as Settings, saveSettings: () => {}, now: () => new Date(0) })
  const line = (summary?: string) => notices.noticeOf('clips', summary)?.line
  notices.checked('clips', false)
  expect(line('clips-dl, about 40 MB')).toBe('Needs clips-dl, about 40 MB')
  expect(line()).toBe('Needs an extra download')
  notices.checked('clips', false, { downloadFailed: true })
  expect(line()).toBe("The download didn't finish")
  notices.checked('clips', true)
  notices.outdated('clips', { needed: '' })
  expect(line()).toBe('What it downloaded may be out of date')
  notices.checked('clips', true, { fresh: true })
  notices.outdated('clips', { what: 'clips-dl', needed: '' })
  expect(line()).toBeUndefined()
  notices.checked('other', true)
  notices.outdated('other', { what: 'other-dl', needed: '' })
  expect(notices.noticeOf('other')?.line).toBe('other-dl may be out of date')
  notices.checked('other', true, { downloadFailed: true })
  expect(notices.noticeOf('other')?.line).toBe("The update didn't finish")
})

it('an extension that knows nothing of this still gets the question and its card', async () => {
  const { extension } = program('clips')
  const { summary: _, ...older } = extension.setup!
  const t = open(tempGarage(), [{ ...extension, setup: older }])
  t.turn('clips', true)
  await t.checked('clips')
  expect(t.info('clips').setup).toEqual({ description: 'For videos: clips-dl, about 40 MB.', status: 'missing' })
  expect(t.notice('clips')).toMatchObject({ why: 'missing', ask: true })
})
