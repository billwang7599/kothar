// The out-of-process extension protocol (@kothar/extension-api/protocol) against what the core does today: every
// member of a real host has an entry, the protocol's ACL is the core's (HOST_USES, FREE_HOST_CALLS, FIELD_USES), and
// every Extension field with callbacks has its hooks. Nothing here speaks the protocol yet; this keeps the spec from
// drifting until something does. Fake engine only.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { EXTENSION_METHODS, extensionFieldOf, HOST_METHODS, hostWireMethods } from '@kothar/extension-api/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { FIELD_USES, FREE_HOST_CALLS, HOST_USES } from './extension-uses.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('the protocol host table', () => {
  it('has an entry for every member of a host the core really builds', async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-protocol-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    let host: ExtensionHost | undefined
    const probe: Extension = {
      id: 'probe',
      name: 'Probe',
      description: '',
      enabledByDefault: true,
      onStart: ({ host: given }) => {
        host = given
      },
    }
    const core = openCore({
      garage,
      adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)],
      defaultEngine: 'fake',
      machine: sandboxingMachine,
      extensions: [probe],
    })
    cleanups.push(() => core.close(true))
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
    await core.refreshEngines()
    await until(() => host !== undefined)
    const missing = Object.keys(host!).filter((name) => !Object.hasOwn(HOST_METHODS, name))
    expect(missing, 'host members with no protocol entry: add them to HOST_METHODS').toEqual([])
  })

  it('needs exactly the uses the in-process guard needs', () => {
    for (const [name, entry] of Object.entries(HOST_METHODS)) {
      const expected = HOST_USES[name as keyof ExtensionHost] ?? (FREE_HOST_CALLS.includes(name as keyof ExtensionHost) ? null : 'unlisted')
      expect([name, entry.use]).toEqual([name, expected])
    }
    const listed = [...Object.keys(HOST_USES), ...FREE_HOST_CALLS].sort()
    expect(Object.keys(HOST_METHODS).sort()).toEqual(listed)
  })

  it('opens no wire method without the use its host member needs', () => {
    for (const [method, use] of hostWireMethods()) {
      const member = method.split('.')[1]!
      // host.process.stop and host.use.call: protocol methods, checked in protocol.test.ts.
      if (member === 'process' || method === 'host.use.call') continue
      expect([method, use]).toEqual([method, HOST_METHODS[member as keyof typeof HOST_METHODS].use])
    }
  })
})

describe('the protocol hook table', () => {
  const fieldUses = new Map<string, string>(FIELD_USES)

  // Fields the in-process guard asks no use for (usesOf skips them), so a community extension can have them without
  // listing anything. The protocol names the use each belongs with; enforcing it is step 6 of the plan, which has to
  // decide whether that refuses extensions already published (docs/extension-protocol.md, Open questions).
  const unguarded = new Map([
    ['toolsPending', 'tools'],
    ['contextInstructions', 'instructions'],
    ['needs', 'setup'],
  ])

  it('needs, for each hook and callback, the use its Extension field needs', () => {
    for (const [method, entry] of Object.entries(EXTENSION_METHODS)) {
      const field = extensionFieldOf(method)
      expect([method, entry.use]).toEqual([method, fieldUses.get(field) ?? unguarded.get(field)])
    }
  })

  it('knows which fields the in-process guard still skips, and no others', () => {
    expect([...unguarded.keys()].filter((field) => fieldUses.has(field))).toEqual([])
  })

  it('covers every Extension field with code in it that the guard knows', () => {
    const covered = new Set(Object.keys(EXTENSION_METHODS).map(extensionFieldOf))
    // Fields that are data only: nothing to call.
    const dataOnly = new Set(['prompts', 'settings', 'spaceSettings', 'chats', 'modelRoles'])
    const uncovered = [...fieldUses.keys()].filter((field) => !covered.has(field) && !dataOnly.has(field))
    expect(uncovered).toEqual([])
  })
})
