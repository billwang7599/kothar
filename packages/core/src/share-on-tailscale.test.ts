// The sharing policy (share-on-tailscale.ts) over the core's own state (share-state.ts), with a fake Tailscale. What
// each failing step leaves is tested through the window (phone-access.test.ts) and the CLI (cli server-commands.test.ts).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openRemoteAccess } from './remote-access.ts'
import { share, stopSharing, type ShareStore } from './share-on-tailscale.ts'
import { openShareState } from './share-state.ts'
import type { Machine } from './shared.ts'
import { publishedPorts, savePublishedPorts } from './tailscale.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const NAME = 'box.tail1234.ts.net'
const ORIGIN = `https://${NAME}`
const CORE = 'http://127.0.0.1:4317'

function setup() {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-share-'))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const access = openRemoteAccess({ garage, app: '0', name: 'box' })
  const state = openShareState({ access: () => access, open: () => access, garage, corePort: () => 4317 })
  const entries: Record<string, string> = {}
  const run: Machine['run'] = async (_command, args) => {
    const ok = (json: unknown) => ({ code: 0, stdout: JSON.stringify(json), stderr: '' })
    if (args[0] === 'status') return ok({ BackendState: 'Running', Self: { DNSName: `${NAME}.`, CapMap: { https: null } } })
    if (args[1] === 'status') return ok({ Web: Object.fromEntries(Object.entries(entries).map(([port, Proxy]) => [`${NAME}:${port}`, { Handlers: { '/': { Proxy } } }])) })
    const port = args.find((arg) => arg.startsWith('--https='))!.slice('--https='.length)
    if (args.at(-1) === 'off') delete entries[port]
    else entries[port] = args.at(-1)!
    return ok({})
  }
  const store: ShareStore = { read: async () => state.read(), change: async (since, change) => state.change(since, change) }
  return { garage, access, state, entries, store, tailscale: { machine: { run }, cwd: garage, platform: 'linux' as const } }
}

it('shares again when another change landed in between, and gives up without leaving its entry when they keep landing', async () => {
  const { access, state, entries, store, tailscale } = setup()
  let landing = 1
  const interrupted: ShareStore = {
    ...store,
    change: (since, change) => {
      // Someone else's stop, just before.
      if (landing-- > 0) state.change(state.read().revision, { forgetExcept: [], entriesGone: true })
      return store.change(since, change)
    },
  }
  expect(await share({ store: interrupted, tailscale })).toMatchObject({ ok: true, already: false, url: `${ORIGIN}/` })
  expect(await stopSharing({ store, tailscale })).toMatchObject({ ok: true, removed: true })
  landing = Infinity
  expect(await share({ store: interrupted, tailscale })).toEqual({ ok: false, problem: expect.objectContaining({ kind: 'busy' }), left: { origins: [], entry: false } })
  expect(entries).toEqual({})
  expect(access.publicOrigins()).toEqual([])
})

it('a failed share leaves the entry up when someone else has shared through it meanwhile', async () => {
  const { access, state, entries, store, tailscale } = setup()
  const failing: ShareStore = {
    ...store,
    change: async (_since, change) => {
      state.change(state.read().revision, change)
      throw new Error('no answer')
    },
  }
  expect(await share({ store: failing, tailscale })).toMatchObject({ ok: false, problem: { kind: 'save-failed' }, left: { origins: [ORIGIN], entry: true } })
  expect(entries).toEqual({ 443: CORE })
  expect(access.publicOrigins()).toEqual([ORIGIN])
})

it('a failed share touches no entry but its own', async () => {
  const { garage, entries, store, tailscale } = setup()
  Object.assign(entries, { 443: 'http://127.0.0.1:3000', 4443: CORE })
  mkdirSync(join(garage, 'devices.json.tmp'))
  expect(await share({ store, tailscale }, { orFreePort: true })).toMatchObject({ ok: false, left: { origins: [], entry: false } })
  expect(entries).toEqual({ 443: 'http://127.0.0.1:3000', 4443: CORE })
})

it('refuses a change made from an older state, one put back to how it was included', () => {
  const { garage, state } = setup()
  const { revision } = state.read()
  expect(state.change(revision, { allow: ORIGIN }).changed).toBe(true)
  const on = state.read().revision
  expect(state.change(on, { forgetExcept: [], entriesGone: true }).changed).toBe(true)
  expect(state.change(revision, { allow: ORIGIN })).toMatchObject({ changed: false, state: { origins: [] } })
  expect(publishedPorts(garage)).toEqual([])
  // A CLI from before share-state.ts writes tailscale.json itself: that counts as a change too.
  const { revision: before } = state.read()
  savePublishedPorts(garage, [4317])
  expect(state.change(before, { forgetExcept: [], entriesGone: true }).changed).toBe(false)
})
