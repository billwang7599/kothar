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
import type { ClientMessage, CoreMessage } from './shared.ts'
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

  /** Opens Kothar on a main folder, as main.ts does: a new one, or the same one again after a close. */
  async function open(garage = tempDir(), { steps = [], ...options }: LiveOptions = {}) {
    const community = await loadCommunityExtensions(garage, (id) => savedOn(garage, id))
    const adapter = createFakeAdapter(steps, 0)
    const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [], community, ...options })
    cleanups.push(() => core.close(true))
    core.setWorkFolder(join(garage, 'work'))
    await core.refreshEngines()
    const messages: CoreMessage[] = []
    core.onMessage((message) => messages.push(message))
    const replies: CoreMessage[] = []
    const handle = (message: ClientMessage) => core.handle(message, (reply) => replies.push(reply))
    const info = (id: string) => core.extensions().find((extension) => extension.id === id)

    const folders = new Map<string, string>()
    /** Installs this version, or updates to it, from its folder. */
    const install = (id: string, { version = '1.0.0', body = '', before = '', uses = ['events'] }: LiveVersion = {}) => {
      const folder = folders.get(id) ?? tempDir()
      folders.set(id, folder)
      mkdirSync(folder, { recursive: true })
      const manifest = { id, name: `Extension ${id}`, version, author: 'Someone', description: 'Does a thing.', api: 1, uses }
      writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest))
      writeFileSync(join(folder, 'main.mjs'), `${before}\nexport default { id: '${id}', name: 'Extension ${id}', description: '', enabledByDefault: false${body} }\n`)
      handle({ type: 'market.installLocal', path: folder })
      const reply = replies.at(-1)
      if (reply?.type !== 'market.localInstalled') throw new Error(`Not installed: ${JSON.stringify(reply)}`)
    }
    const turn = (id: string, enabled: boolean) => {
      if (enabled && !core.communityExtensions()) handle({ type: 'communityExtensions.setEnabled', enabled: true })
      handle({ type: 'extension.setEnabled', extensionId: id, enabled })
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
