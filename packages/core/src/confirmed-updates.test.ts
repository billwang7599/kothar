// Updates the user confirmed: an extension that was on stays on only when exactly what they were shown is what arrived
// (coversUpdate in approvals.ts). Everything else turns it off, as an unconfirmed update always does.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionManifest } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { approvalsFile, historyFile } from './approvals.ts'
import { openCore, type Core } from './core.ts'
import { extensionsOverRpc } from './extension-rpc.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { savedOn, savedSwitch } from './main.ts'
import { communityDir } from './installed-items.ts'
import { sha256 } from './market-release.ts'
import type { CatalogEntry, ClientMessage, ConfirmedUpdate, CoreMessage } from './shared.ts'
import { CATALOG_URL, type FakeRepo, fakeGitHub } from './test-github.ts'

let dirs: string[] = []
let cores: Core[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(cores.map((core) => core.close(true)))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  cores = []
})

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
const code = (id: string, version: string) => `export default { id: '${id}', name: 'Extension ${id}', description: '${version}', enabledByDefault: true }\n`
const hash = (text: string) => sha256(Buffer.from(text))
const release = (id: string, version: string, change: Partial<ExtensionManifest> = {}, main = code(id, version)): NonNullable<FakeRepo> => ({
  tag: `v${version}`,
  files: { 'manifest.json': JSON.stringify(manifestOf(id, { version, ...change })), 'main.mjs': main },
  digests: true,
})
const shownAs = (id: string, version: string, change: Partial<ConfirmedUpdate> = {}): ConfirmedUpdate => ({
  tag: `v${version}`,
  version,
  main: hash(code(id, version)),
  added: [],
  ...change,
})

// A folder in the list's place can't be read, whoever runs this.
const hideApprovals = (garage: string) => {
  renameSync(approvalsFile(garage), `${approvalsFile(garage)}.kept`)
  mkdirSync(approvalsFile(garage))
}
const showApprovals = (garage: string) => {
  rmSync(approvalsFile(garage), { recursive: true })
  renameSync(`${approvalsFile(garage)}.kept`, approvalsFile(garage))
}

// Kothar with these installed at 1.0.0 (on unless named in off), and the releases their repos have now.
async function start(repos: Record<string, FakeRepo>, { off = [] as string[], installed = {} as Partial<ExtensionManifest>, main = code, unread = false, community = true, repoOf = (id: string) => `someone/${id}`, extensionProcesses = extensionsOverRpc(process.env) } = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-updates-')))
  dirs.push(garage)
  const ids = Object.keys(repos)
  for (const id of ids) {
    const dir = join(communityDir(garage), id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifestOf(id, installed)))
    writeFileSync(join(dir, 'main.mjs'), main(id, '1.0.0'))
    writeFileSync(join(dir, 'installed.json'), JSON.stringify({ source: 'marketplace', repo: `someone/${id}`, tag: 'v1.0.0', version: '1.0.0', installedAt: '2026-12-01T00:00:00.000Z', sha256: {} }))
  }
  const extensions = Object.fromEntries(ids.map((id) => [id, { enabled: !off.includes(id) }]))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: community, extensions }))
  const catalog = ids.map((id): CatalogEntry => ({ id, kind: 'extension', name: id, author: 'Someone', description: 'D', repo: repoOf(id) }))
  const github = fakeGitHub(catalog, Object.fromEntries(ids.map((id) => [repoOf(id), repos[id]])))
  const adapter = createFakeAdapter([], 0)
  // They were turned on in an earlier run, whose list this one can't read.
  if (unread) {
    await loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id))
    hideApprovals(garage)
  }
  const core = openCore({
    garage,
    adapters: [adapter],
    defaultEngine: adapter.id,
    machine: sandboxingMachine,
    extensions: [],
    community: await loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id), { extensionProcesses }),
    extensionProcesses,
    marketplaceUrl: CATALOG_URL,
    fetch: github.fetch,
  })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  const info = (id: string) => core.extensions().find((m) => m.id === id)!
  // Sends updates and waits until each one is answered.
  const update = async (...updates: { id: string; confirmed?: unknown; turnOn?: true }[]) => {
    for (const { id, ...rest } of updates) handle({ type: 'market.install', kind: 'extension', id, ...rest } as ClientMessage)
    const answers = () => messages.filter((m) => m.type === 'market.installed').length + replies.filter((m) => m.type === 'market.installFailed').length
    await vi.waitFor(() => expect(answers()).toBe(updates.length))
  }
  const errors = () => messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
  return { garage, core, github, messages, replies, handle, info, update, errors }
}

describe('an extension that is on, updated', () => {
  it('stays on when exactly what the user was shown arrives, asking for the same', async () => {
    const t = await start({ counter: release('counter', '1.1.0') }, { extensionProcesses: false })
    await t.update({ id: 'counter', confirmed: shownAs('counter', '1.1.0') })
    expect(t.info('counter')).toMatchObject({ enabled: true, community: { version: '1.1.0', running: '1.0.0', approved: { version: '1.1.0', tag: 'v1.1.0' } } })
    expect(t.errors()).toEqual([])
    // Its new code runs from the next start, which the one restart notice says.
    expect(t.core.restart().changes).toEqual([{ id: 'counter', name: 'Extension counter', change: 'update' }])
    const next = await loadCommunityExtensions(t.garage, (id) => savedOn(t.garage, id))
    expect(next[0]).toMatchObject({ extension: { description: '1.1.0' } })
    expect(next[0]).not.toHaveProperty('held')
    const history = readFileSync(historyFile(t.garage), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(history.at(-1)).toMatchObject({ event: 'approved', version: '1.1.0', reason: 'confirmed with its update' })
  })

  it('stays on when what it newly asks for was shown as new', async () => {
    const t = await start({ counter: release('counter', '1.1.0', { uses: ['commands', 'run'], background: true }) })
    await t.update({ id: 'counter', confirmed: shownAs('counter', '1.1.0', { added: ['run'], background: true }) })
    expect(t.info('counter')).toMatchObject({ enabled: true, community: { approved: { version: '1.1.0', uses: ['run', 'commands'], background: true } } })
  })

  it.each<[string, NonNullable<FakeRepo>, unknown]>([
    ['nothing was confirmed', release('counter', '1.1.0'), undefined],
    ['it asks for more than was shown', release('counter', '1.1.0', { uses: ['commands', 'run'] }), shownAs('counter', '1.1.0')],
    ['it runs in the background, which was not shown', release('counter', '1.1.0', { background: true }), shownAs('counter', '1.1.0')],
    ['a newer version than the one shown arrives', release('counter', '1.2.0'), shownAs('counter', '1.1.0')],
    ['the same version arrives from another release', { ...release('counter', '1.1.0'), tag: 'v1.1.0-again' }, shownAs('counter', '1.1.0')],
    ['the release holds other code than was listed', release('counter', '1.1.0', {}, `${code('counter', '1.1.0')}// swapped`), shownAs('counter', '1.1.0')],
    ['the listing never said which code', release('counter', '1.1.0'), shownAs('counter', '1.1.0', { main: undefined })],
    ['the confirmation is not whole', release('counter', '1.1.0'), { ...shownAs('counter', '1.1.0'), added: 'commands' }],
  ])('turns off when %s', async (_, now, confirmed) => {
    const t = await start({ counter: now })
    await t.update({ id: 'counter', confirmed })
    expect(t.info('counter')).toMatchObject({ enabled: false, community: { approved: { version: '1.0.0' } } })
    expect(t.errors()).toEqual([expect.stringMatching(/^Extension counter was turned off: .*[Tt]urn it on again/)])
    expect(JSON.parse(readFileSync(approvalsFile(t.garage), 'utf8')).counter.version).toBe('1.0.0')
  })

  it('says it now runs in the background when that is what the update newly asks for', async () => {
    const t = await start({ counter: release('counter', '1.1.0', { background: true }) })
    await t.update({ id: 'counter' })
    expect(t.errors()).toEqual(["Extension counter was turned off: its update also keeps running while it's on. Turn it on again in Settings → Extension counter to allow that."])
  })

  it('says what it asks for beyond what the user turned on, not beyond the files it replaced', async () => {
    const wider: Partial<ExtensionManifest> = { uses: ['commands', 'run'] }
    const t = await start({ counter: release('counter', '1.1.0', wider) })
    // The files on disk changed since the user turned them on, and ask for more than they saw.
    writeFileSync(join(communityDir(t.garage), 'counter', 'manifest.json'), JSON.stringify(manifestOf('counter', wider)))
    await t.update({ id: 'counter' })
    expect(t.info('counter').enabled).toBe(false)
    expect(t.errors()).toEqual([expect.stringContaining('its update also runs programs on your computer')])
  })

  it('stays on when it only names the chat files that came with the memory the user approved', async () => {
    const t = await start({ counter: release('counter', '1.1.0', { uses: ['memory', 'chatFiles'] }) }, { installed: { uses: ['memory'] } })
    await t.update({ id: 'counter', confirmed: shownAs('counter', '1.1.0') })
    expect(t.info('counter')).toMatchObject({ enabled: true, community: { approved: { version: '1.1.0', uses: ['memory', 'chatFiles'] } } })
    expect(t.errors()).toEqual([])
  })

  it("turns off when it now comes from another repo than the one the user turned on", async () => {
    const t = await start({ counter: release('counter', '1.1.0') }, { repoOf: () => 'someone-else/counter' })
    await t.update({ id: 'counter', confirmed: shownAs('counter', '1.1.0') })
    expect(t.info('counter')).toMatchObject({ enabled: false, community: { version: '1.1.0', repo: 'someone-else/counter' } })
  })

  it('keeps its own switch on while community extensions are off, and runs nothing', async () => {
    const t = await start({ counter: release('counter', '1.1.0') }, { community: false })
    await t.update({ id: 'counter', confirmed: shownAs('counter', '1.1.0') })
    expect(t.info('counter')).toMatchObject({ enabled: true, community: { approved: { version: '1.1.0' } } })
    expect(t.info('counter').community?.running).toBeUndefined()
    expect(t.core.restart().changes).toEqual([])
  })

  it('runs the new version at once where extensions start without a restart', async () => {
    const t = await start({ counter: release('counter', '1.1.0') }, { extensionProcesses: true })
    await t.update({ id: 'counter', confirmed: shownAs('counter', '1.1.0') })
    await t.core.extensionSwapsDone()
    expect(t.info('counter')).toMatchObject({ enabled: true, community: { running: '1.1.0' } })
    expect(t.core.restart().changes).toEqual([])
  })
})

describe('updated while the list of approved extensions can’t be read', () => {
  const WAITS = /^Extension counter 1\.1\.0 is installed, but Kothar can't read its list of the extensions you turned on just now, so the new version won't run yet\. Restart Kothar, then turn it on again in Settings → Extension counter\.$/
  // Says its version in globalThis when its code is run, so a test sees any run of the new files.
  const noting = (id: string, version: string) => `globalThis.kotharRan = [...(globalThis.kotharRan ?? []), '${version}']\n${code(id, version)}`
  const ran = () => (globalThis as { kotharRan?: string[] }).kotharRan ?? []
  const update = release('counter', '1.1.0', { uses: ['commands', 'run'] }, noting('counter', '1.1.0'))
  const confirmed = shownAs('counter', '1.1.0', { main: hash(noting('counter', '1.1.0')), added: ['run'] })
  afterEach(() => delete (globalThis as { kotharRan?: string[] }).kotharRan)

  it.each([
    ['since before Kothar started', true, false, confirmed],
    ['since before Kothar started, with extensions that start live', true, true, confirmed],
    ['since then', false, false, confirmed],
    ['since then, with extensions that start live', false, true, confirmed],
    ['since then, and nothing was confirmed', false, true, undefined],
  ])('%s: its switch stays on, it says why, and the new files wait to be turned on', async (_, unread, extensionProcesses, yes) => {
    const t = await start({ counter: update }, { main: noting, unread, extensionProcesses })
    if (!unread) hideApprovals(t.garage)
    await t.update({ id: 'counter', confirmed: yes })
    await t.core.extensionSwapsDone()
    expect(t.replies.filter((m) => m.type === 'market.installFailed')).toEqual([])
    expect(t.info('counter').enabled).toBe(true)
    expect(t.errors()).toEqual([expect.stringMatching(WAITS)])
    // Nor when something else would start it: the switch for all of them.
    t.handle({ type: 'communityExtensions.setEnabled', enabled: false })
    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    await t.core.extensionSwapsDone()
    expect(ran()).not.toContain('1.1.0')
    expect(t.info('counter').community?.running).not.toBe('1.1.0')

    // The next start, still unread: on, and not run. Then readable: held until it's turned on.
    const again = () => loadCommunityExtensions(t.garage, (id) => savedOn(t.garage, id), (id) => savedSwitch(t.garage, id), { extensionProcesses })
    const [still] = await again()
    expect(still).toMatchObject({ loadError: expect.stringContaining("can't read its list") })
    expect(still!.extension).toBeUndefined()
    showApprovals(t.garage)
    const [held] = await again()
    expect(held).toMatchObject({ held: 'it changed from 1.0.0, which you turned on, to 1.1.0' })
    expect(held!.extension).toBeUndefined()
    expect(ran()).not.toContain('1.1.0')
  })

  it('runs once it’s turned on, after the list is back', async () => {
    const t = await start({ counter: update }, { main: noting, unread: true, extensionProcesses: true })
    await t.update({ id: 'counter', confirmed })
    showApprovals(t.garage)
    t.handle({ type: 'extension.setEnabled', extensionId: 'counter', enabled: false })
    t.handle({ type: 'extension.setEnabled', extensionId: 'counter', enabled: true })
    await t.core.extensionSwapsDone()
    expect(t.info('counter')).toMatchObject({ enabled: true, community: { version: '1.1.0', running: '1.1.0', approved: { version: '1.1.0' } } })
  })

  it('stays on as any confirmed update once the list is back, though Kothar started without it', async () => {
    const t = await start({ counter: update }, { main: noting, unread: true })
    showApprovals(t.garage)
    await t.update({ id: 'counter', confirmed })
    expect(t.errors()).toEqual([])
    expect(t.info('counter')).toMatchObject({ enabled: true, community: { approved: { version: '1.1.0' } } })
  })

  it('one that was off stays off, with nothing said', async () => {
    const t = await start({ counter: update }, { main: noting, off: ['counter'] })
    hideApprovals(t.garage)
    await t.update({ id: 'counter', confirmed })
    expect(t.errors()).toEqual([])
    expect(t.info('counter').enabled).toBe(false)
  })
})

it.each<[string, object]>([
  ['confirmed', { confirmed: shownAs('counter', '1.1.0') }],
  ['sent as a new install', { turnOn: true }],
])('one that was off stays off, %s', async (_, how) => {
  const t = await start({ counter: release('counter', '1.1.0') }, { off: ['counter'] })
  await t.update({ id: 'counter', ...how })
  expect(t.info('counter')).toMatchObject({ enabled: false, community: { version: '1.1.0' } })
})

it('one the user had turned on and then off stays off, and its new version is not approved', async () => {
  const t = await start({ counter: release('counter', '1.1.0') })
  t.handle({ type: 'extension.setEnabled', extensionId: 'counter', enabled: false })
  await t.update({ id: 'counter', confirmed: shownAs('counter', '1.1.0') })
  expect(t.info('counter')).toMatchObject({ enabled: false, community: { version: '1.1.0', approved: { version: '1.0.0' } } })
})

it('updates the rest when one of several fails, and leaves that one as it was, still on', async () => {
  const broken = release('broken', '1.1.0')
  delete broken.files['main.mjs']
  const t = await start({ alpha: release('alpha', '1.1.0'), broken, zulu: release('zulu', '1.1.0') })
  await t.update(...['alpha', 'broken', 'zulu'].map((id) => ({ id, confirmed: shownAs(id, '1.1.0') })))
  expect(['alpha', 'broken', 'zulu'].map((id) => [t.info(id).enabled, t.info(id).community?.version])).toEqual([[true, '1.1.0'], [true, '1.0.0'], [true, '1.1.0']])
  expect(t.replies.filter((r) => r.type === 'market.installFailed')).toEqual([expect.objectContaining({ id: 'broken', error: expect.stringContaining('has no main.mjs') })])
  expect(readFileSync(join(communityDir(t.garage), 'broken', 'main.mjs'), 'utf8')).toBe(code('broken', '1.0.0'))
})

describe('the last check, from disk', () => {
  it('answers with nothing asked of the network, and says when it was', async () => {
    const t = await start({ counter: release('counter', '1.1.0') })
    // Never checked: no answer, and no request.
    t.handle({ type: 'marketplace.list', saved: true })
    t.handle({ type: 'marketplace.list' })
    await vi.waitFor(() => expect(t.replies).toHaveLength(1))
    expect(t.replies[0]).toMatchObject({ entries: [{ latest: { version: '1.1.0', main: hash(code('counter', '1.1.0')) } }], checkedAt: expect.any(Number) })
    expect(t.replies[0]).not.toHaveProperty('saved')
    const calls = t.github.calls.length
    t.handle({ type: 'marketplace.list', saved: true })
    await vi.waitFor(() => expect(t.replies).toHaveLength(2))
    expect(t.replies[1]).toMatchObject({ saved: true, entries: [{ latest: { version: '1.1.0' } }], checkedAt: (t.replies[0] as { checkedAt: number }).checkedAt })
    expect(t.github.calls).toHaveLength(calls)
  })

  it("isn't given while the Marketplace is off", async () => {
    const t = await start({ counter: release('counter', '1.1.0') })
    t.handle({ type: 'marketplace.list' })
    await vi.waitFor(() => expect(t.replies).toHaveLength(1))
    t.handle({ type: 'marketplace.setEnabled', enabled: false })
    t.handle({ type: 'marketplace.list', saved: true })
    t.handle({ type: 'marketplace.list' })
    await vi.waitFor(() => expect(t.replies).toHaveLength(2))
    expect(t.replies[1]).toMatchObject({ error: expect.any(String) })
  })
})
