// A core for tests of community extensions turned on and updated while Kothar runs: each extension is a folder on this
// computer that's installed as Settings' "Install from folder" does, and says what it does in heard().
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionManifest } from '@kothar/extension-api'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { openCore } from './core.ts'
import { savedOn } from './main.ts'
import { sha256 } from './market-release.ts'
import type { CatalogEntry, ClientMessage, ConfirmedUpdate, CoreMessage } from './shared.ts'
import { CATALOG_URL, type FakeRepo, fakeGitHub } from './test-github.ts'
import { until } from './test-wait.ts'

/** One version of an extension. body: more of its fields, as code; before: code run as it's imported. */
export type LiveVersion = { version?: string; body?: string; before?: string } & Partial<Pick<ExtensionManifest, 'uses'>>

const live = globalThis as { kotharHeard?: string[] }
/** What the extensions have said so far, in order. */
export const heard = () => (live.kotharHeard ??= [])
/** Code for an extension that says this. */
export const say = (text: string) => `(globalThis.kotharHeard ??= []).push(${JSON.stringify(text)})`
/** onStart and onStop that say so. */
export const SAYS_BOTH = (name: string) => `, onStart() { ${say(`${name} starts`)} }, onStop() { ${say(`${name} stops`)} }`

export type LiveOptions = Partial<Omit<Parameters<typeof openCore>[0], 'garage' | 'community'>> & { steps?: FakeStep[] }

export function liveExtensions() {
  const cleanups: (() => void | Promise<void>)[] = []
  const tempDir = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-live-')))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    return dir
  }

  // What the Marketplace has: each extension's latest release.
  const catalog: CatalogEntry[] = []
  const repos: Record<string, FakeRepo> = {}
  const filesOf = (id: string, { version = '1.0.0', body = '', before = '', uses = ['events'] }: LiveVersion) => ({
    'manifest.json': JSON.stringify({ id, name: `Extension ${id}`, version, author: 'Someone', description: 'Does a thing.', api: 1, uses }),
    'main.mjs': `${before}\nexport default { id: '${id}', name: 'Extension ${id}', description: '${version}', enabledByDefault: false${body} }\n`,
  })
  const publish = (id: string, version: LiveVersion) => {
    if (!catalog.some((entry) => entry.id === id)) catalog.push({ id, kind: 'extension', name: id, author: 'Someone', description: 'D', repo: `someone/${id}` })
    passed += 11 * 60_000
    repos[`someone/${id}`] = { tag: `v${version.version ?? '1.0.0'}`, files: filesOf(id, version), digests: true }
  }

  const github = fakeGitHub(catalog, repos)
  // A release that was looked up is kept for ten minutes, so each new one comes later than that.
  let passed = 0
  const now = () => new Date(Date.now() + passed)

  /** Opens Kothar on a main folder, as main.ts does: a new one, or the same one again after a close. */
  async function open(garage = tempDir(), { steps = [], ...options }: LiveOptions = {}) {
    const community = await loadCommunityExtensions(garage, (id) => savedOn(garage, id))
    const adapter = createFakeAdapter(steps, 0)
    const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [], community, marketplaceUrl: CATALOG_URL, fetch: github.fetch, now, extensionCheckMs: 5, ...options })
    cleanups.push(() => core.close(true))
    core.setWorkFolder(join(garage, 'work'))
    await core.refreshEngines()
    const messages: CoreMessage[] = []
    core.onMessage((message) => messages.push(message))
    const replies: CoreMessage[] = []
    // One window: the core knows it by its reply.
    const reply = (message: CoreMessage) => void replies.push(message)
    const handle = (message: ClientMessage) => core.handle(message, reply)
    const info = (id: string) => core.extensions().find((extension) => extension.id === id)

    const folders = new Map<string, string>()
    /** Installs this version, or updates to it, from its folder. */
    const install = (id: string, version: LiveVersion = {}) => {
      const folder = folders.get(id) ?? tempDir()
      folders.set(id, folder)
      mkdirSync(folder, { recursive: true })
      for (const [name, text] of Object.entries(filesOf(id, version))) writeFileSync(join(folder, name), text)
      handle({ type: 'market.installLocal', path: folder })
      const reply = replies.at(-1)
      if (reply?.type !== 'market.localInstalled') throw new Error(`Not installed: ${JSON.stringify(reply)}`)
    }
    const turn = (id: string, enabled: boolean) => {
      if (enabled && !core.communityExtensions()) handle({ type: 'communityExtensions.setEnabled', enabled: true })
      handle({ type: 'extension.setEnabled', extensionId: id, enabled })
    }
    // Waits for the Marketplace's answer to this install or update.
    const fromMarket = async (id: string, more: object) => {
      const answers = () => messages.filter((m) => m.type === 'market.installed').length + replies.filter((m) => m.type === 'market.installFailed').length
      // As the Marketplace looks releases up when it's opened.
      const lists = () => replies.filter((m) => m.type === 'marketplace.catalog').length
      const listed = lists()
      handle({ type: 'marketplace.list' })
      await until(() => lists() > listed, { what: 'the Marketplace' })
      const before = answers()
      handle({ type: 'market.install', kind: 'extension', id, ...more } as ClientMessage)
      await until(() => answers() > before, { what: `${id} from the Marketplace` })
      const last = replies.at(-1)
      if (last?.type === 'market.installFailed') throw new Error(`Not installed: ${JSON.stringify(last)}`)
    }
    return {
      garage,
      core,
      messages,
      replies,
      handle,
      info,
      install,
      turn,
      /** Installs it and turns it on, and waits until it runs. */
      async run(id: string, version?: LiveVersion) {
        install(id, version)
        turn(id, true)
        await until(() => info(id)?.community?.running !== undefined, { what: `${id} to run` })
      },
      /** Installs it from the Marketplace, turned on as its Install does, and waits until it runs. */
      async get(id: string, version: LiveVersion = {}) {
        publish(id, version)
        await fromMarket(id, { turnOn: true, asks: { uses: version.uses ?? ['events'] } })
        await until(() => info(id)?.community?.running !== undefined, { what: `${id} to run` })
      },
      /** Updates it from the Marketplace, as the user confirmed it with everything it newly asks for. */
      async update(id: string, version: LiveVersion) {
        publish(id, version)
        const files = repos[`someone/${id}`]!.files
        const confirmed: ConfirmedUpdate = { tag: `v${version.version}`, version: version.version!, main: sha256(Buffer.from(files['main.mjs'] as string)), added: version.uses ?? ['events'] }
        await fromMarket(id, { confirmed })
      },
      errors: () => messages.flatMap((m) => (m.type === 'error' ? [m.message] : [])),
      /** Waits until nothing is on its way in. */
      settled: () => until(() => core.extensions().every((extension) => !extension.community?.switching), { what: 'every switch to end' }),
    }
  }

  return {
    open,
    tempDir,
    async cleanUp() {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
      delete live.kotharHeard
    },
  }
}
