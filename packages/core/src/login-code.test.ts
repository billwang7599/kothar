// A device sign-in's one-time code goes from the engine's login event to the accounts state the UI draws, on its own,
// for a new account and for one signed in again.
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter, LoginEvent } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The fake engine, whose sign-in emits what the test hands it, and finishes when told. */
function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-login-code-')))
  dirs.push(garage)
  const fake = createFakeAdapter([], 0)
  let emitLogin: (event: LoginEvent) => void = () => {}
  const headless: (boolean | undefined)[] = []
  const login: NonNullable<Adapter['accounts']>['login'] = (machine, _dir, emit) => {
    headless.push(machine.headless)
    emitLogin = emit
    return { submitCode: () => {}, cancel: () => {} }
  }
  const adapter: Adapter = { ...fake, accounts: { ...fake.accounts!, login } }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  const accounts = () => core.accounts().find((a) => a.engine === 'fake')!
  return { garage, core, headless, handle, accounts, emit: (event: LoginEvent) => emitLogin(event) }
}

const DEVICE: LoginEvent = {
  type: 'url',
  url: 'https://example.com/device',
  noCode: true,
  userCode: 'WXYZ-12AB3',
  instructions: 'The code works for 15 minutes.',
}

describe('a device sign-in’s one-time code', () => {
  it('reaches the login state on its own, beside the link and the words', async () => {
    const t = start()
    t.handle({ type: 'account.login', engine: 'fake' })
    t.emit(DEVICE)
    await until(() => t.accounts().login?.url !== undefined)
    expect(t.accounts().login).toEqual({
      url: 'https://example.com/device',
      noCode: true,
      userCode: 'WXYZ-12AB3',
      instructions: 'The code works for 15 minutes.',
    })
  })

  it('keeps the account being signed in again beside the code', async () => {
    const t = start()
    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'default' })
    t.emit(DEVICE)
    await until(() => t.accounts().login?.url !== undefined)
    expect(t.accounts().login).toMatchObject({ accountId: 'default', userCode: 'WXYZ-12AB3' })
  })

  it('goes when a new link comes without one, so an old code never shows beside it', async () => {
    const t = start()
    t.handle({ type: 'account.login', engine: 'fake' })
    t.emit(DEVICE)
    await until(() => t.accounts().login?.userCode !== undefined)
    t.emit({ type: 'url', url: 'https://example.com/other', noCode: true })
    await until(() => t.accounts().login?.url === 'https://example.com/other')
    expect(t.accounts().login).toEqual({ url: 'https://example.com/other', noCode: true })
  })

  it('stays out of a sign-in that has none (a browser sign-in)', async () => {
    const t = start()
    t.handle({ type: 'account.login', engine: 'fake' })
    t.emit({ type: 'url', url: 'https://example.com/authorize', noCode: true })
    await until(() => t.accounts().login?.url !== undefined)
    expect(t.accounts().login).toEqual({ url: 'https://example.com/authorize', noCode: true })
  })

  it('goes when the sign-in fails', async () => {
    const t = start()
    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'default' })
    t.emit(DEVICE)
    await until(() => t.accounts().login?.userCode !== undefined)
    t.emit({ type: 'failed', error: 'The code ran out.' })
    expect(t.accounts().login).toEqual({ accountId: 'default', error: 'The code ran out.' })
  })

  it('is asked for when the sign-in comes from a paired device, for that sign-in alone', () => {
    const t = start()
    t.handle({ type: 'account.login', engine: 'fake', away: true })
    expect(t.accounts().login).toEqual({ away: true })
    t.handle({ type: 'account.cancelLogin', engine: 'fake' })
    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'default', away: true })
    expect(t.accounts().login).toEqual({ accountId: 'default', away: true })
    t.handle({ type: 'account.cancelLogin', engine: 'fake' })
    t.handle({ type: 'account.login', engine: 'fake' })
    expect(t.accounts().login).toEqual({})
    expect(t.headless).toEqual([true, true, undefined])
  })

  it('is never written to the main folder or the console', async () => {
    const logged: unknown[][] = []
    const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((name) => vi.spyOn(console, name).mockImplementation((...args: unknown[]) => void logged.push(args)))
    try {
      const t = start()
      t.handle({ type: 'account.login', engine: 'fake', away: true })
      t.emit(DEVICE)
      await until(() => t.accounts().login?.userCode !== undefined)
      t.emit({ type: 'done' })
      await until(() => !t.accounts().login)
      await t.core.close(true)
      const files = readdirSync(t.garage, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
      expect(files.some((file) => file.endsWith('fake.json'))).toBe(true)
      expect(files.filter((file) => readFileSync(file, 'utf8').includes('WXYZ'))).toEqual([])
      expect(JSON.stringify(logged)).not.toContain('WXYZ')
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})
