import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { AccountStatus, Adapter, CoreMessage, EngineStatus } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// Check again (the setup screen, Settings → Engines): the core runs every adapter's detect again and sends what it found, with the adapter's
// install command for an engine that isn't installed.
it('detects engines again on engines.detect, with each adapter’s install command', async () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-engines-detect-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  let status: EngineStatus = { installed: false, signedIn: false }
  const fake = createFakeAdapter([], 0)
  const adapter = { ...fake, install: 'npm install -g fake-engine', about: 'By Fake.', needs: { name: 'Node.js', url: 'https://nodejs.org' }, detect: async () => status }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine })
  cleanups.push(() => core.close(true))
  const heard: CoreMessage[] = []
  core.onMessage((message) => heard.push(message))
  await core.refreshEngines()
  expect(core.engines()[0]).toMatchObject({ id: 'fake', installed: false, install: 'npm install -g fake-engine', about: 'By Fake.', needs: { name: 'Node.js' } })

  status = { installed: true, signedIn: true }
  core.handle({ type: 'engines.detect' }, () => {})
  await until(() => heard.some((m) => m.type === 'engine.updated' && m.engine.installed))
  expect(core.engines()[0]).toMatchObject({ id: 'fake', installed: true, signedIn: true })
})

/** The fake engine, whose sign-in status the test answers, and the core with it on. */
async function withAccounts(status: () => AccountStatus | Promise<AccountStatus>) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-engines-detect-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const fake = createFakeAdapter([], 0)
  const adapter: Adapter = { ...fake, accounts: { ...fake.accounts!, status: async () => status() } }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine })
  cleanups.push(() => core.close(true))
  await core.refreshEngines()
  await core.refreshAccounts()
  return { core, account: () => core.accounts()[0]!.accounts[0]!, handle: (m: Parameters<typeof core.handle>[0]) => core.handle(m, () => {}) }
}

// The window goes by the account, not the engine: read only at start, a sign-in done in a terminal never showed.
it('Check again sees a sign-in done outside Kothar, and one undone', async () => {
  let status: AccountStatus = { signedIn: false }
  const { account, handle } = await withAccounts(() => status)
  expect(account().signedIn).toBe(false)

  status = { signedIn: true, label: 'me@home.test' }
  handle({ type: 'engines.detect' })
  await until(() => account().signedIn === true)
  expect(account().label).toBe('me@home.test')

  status = { signedIn: false }
  handle({ type: 'engines.detect' })
  await until(() => account().signedIn === false)
})

it('a sign-in that goes through while Check again reads its status isn’t undone by the older answer', async () => {
  const asked: ((status: AccountStatus) => void)[] = []
  let held = false
  const { core, account, handle } = await withAccounts(() => (held ? new Promise((resolve) => asked.push(resolve)) : { signedIn: false }))
  held = true
  // Coming back from the browser: the window's focus checks again just before the sign-in ends.
  const checked = core.refreshAccounts()
  await until(() => asked.length === 1)
  held = false
  handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'default' })
  await until(() => core.accounts()[0]!.login?.url !== undefined)
  held = true
  handle({ type: 'account.code', engine: 'fake', code: 'ok' })
  await until(() => asked.length === 2)
  asked[1]!({ signedIn: true })
  await until(() => account().signedIn === true)
  asked[0]!({ signedIn: false })
  await checked
  expect(account().signedIn).toBe(true)
})

it('of two checks at once, the later one counts, whichever answers first', async () => {
  const asked: ((status: AccountStatus) => void)[] = []
  let held = false
  const { core, account } = await withAccounts(() => (held ? new Promise((resolve) => asked.push(resolve)) : { signedIn: true }))
  held = true
  const checks = [core.refreshAccounts(), core.refreshAccounts()]
  await until(() => asked.length === 2)
  asked[1]!({ signedIn: false })
  await checks[1]
  asked[0]!({ signedIn: true })
  await checks[0]
  expect(account().signedIn).toBe(false)
})
