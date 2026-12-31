import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CLAUDE_ERRORS, claudeCode } from './adapters/claude-code.ts'
import { createCodex } from './adapters/codex.ts'
import { errorKindOf } from './adapters/error-kind.ts'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { createOpencode } from './adapters/opencode.ts'
import { PI_ERRORS } from './adapters/pi.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter, LoginEvent } from './shared.ts'
import { until } from './test-wait.ts'

const EXPIRED =
  'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('reading an expired login from the engine’s error', () => {
  it('labels Claude Code’s “cannot be renewed” as auth, not as a usage limit', () => {
    expect(errorKindOf(EXPIRED, CLAUDE_ERRORS)).toBe('auth')
    expect(errorKindOf('API Error: 401 {"type":"error","error":{"type":"authentication_error"}}', CLAUDE_ERRORS)).toBe('auth')
    expect(errorKindOf('Invalid API key · Please run /login', CLAUDE_ERRORS)).toBe('auth')
    expect(errorKindOf('OAuth token has expired', CLAUDE_ERRORS)).toBe('auth')
  })

  it('labels pi’s missing key as auth', () => {
    expect(errorKindOf('No API key found for anthropic', PI_ERRORS)).toBe('auth')
  })

  it('leaves limits, the network and other errors as they were', () => {
    expect(errorKindOf('Claude AI usage limit reached|1700000000', CLAUDE_ERRORS)).toBe('rate_limit')
    expect(errorKindOf('fetch failed', CLAUDE_ERRORS)).toBe('network')
    expect(errorKindOf('Something else went wrong', CLAUDE_ERRORS)).toBe('other')
  })
})

/** The fake engine, whose turns fail with an expired login, and whose sign-ins are recorded with their folders. */
function start(garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-signin-')))) {
  dirs.push(garage)
  const script: FakeStep[] = [{ type: 'turn.started' }, { type: 'turn.completed', error: EXPIRED, errorKind: 'auth' }]
  const fake = createFakeAdapter(script, 0)
  const logins: (string | undefined)[] = []
  const login: NonNullable<Adapter['accounts']>['login'] = (machine, dir, emit, choice) => {
    logins.push(dir)
    return fake.accounts!.login!(machine, dir, (event: LoginEvent) => emit(event), choice)
  }
  let statusReads = 0
  const status: NonNullable<Adapter['accounts']>['status'] = (...args) => {
    statusReads++
    return fake.accounts!.status(...args)
  }
  const adapter: Adapter = { ...fake, accounts: { ...fake.accounts!, login, status } }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  const accounts = () => core.accounts().find((a) => a.engine === 'fake')!
  const account = (id: string) => accounts().accounts.find((a) => a.id === id)!
  const signIn = async () => {
    handle({ type: 'account.login', engine: 'fake' })
    await until(() => accounts().login?.url !== undefined)
    handle({ type: 'account.code', engine: 'fake', code: 'ok' })
    await until(() => !accounts().login)
  }
  const failTurn = async () => {
    await core.refreshEngines()
    handle({ type: 'chat.create', name: 'Space' })
    const chatId = core.chats().at(-1)!.id
    handle({ type: 'chat.send', chatId, text: 'Fix the build' })
    await until(() => core.chats().find((c) => c.id === chatId)!.status === 'idle' && account(accounts().active).expired === true)
    return chatId
  }
  return { garage, core, handle, accounts, account, signIn, failTurn, logins, statusReads: () => statusReads }
}

describe('a sign-in only a browser on this computer can finish', () => {
  it('is said with the engine’s accounts: OpenCode’s, which goes back to localhost, and not Claude Code’s or Codex’s, which have a code', () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-signin-')))
    dirs.push(garage)
    const core = openCore({ garage, adapters: [createCodex(), claudeCode, createOpencode()], defaultEngine: 'codex', machine: sandboxingMachine })
    cores.push(core)
    expect(core.accounts().map((a) => [a.engine, a.localSignIn])).toEqual([['codex', undefined], ['claude-code', undefined], ['opencode', true]])
  })
})

describe('signing an expired account in again', () => {
  it('marks the account the turn ran on as signed out, and only that one, without switching', async () => {
    const t = start()
    await t.signIn()
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'account' })
    await t.failTurn()
    expect(t.account('account')).toMatchObject({ signedIn: false, expired: true })
    expect(t.account('default').expired).toBeUndefined()
    expect(t.accounts().active).toBe('account')
  })

  it('stays signed out through a refresh, though the engine still says signed in, and across a restart', async () => {
    const t = start()
    await t.signIn()
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'account' })
    await t.failTurn()
    await t.core.refreshAccounts()
    expect(t.account('account')).toMatchObject({ signedIn: false, expired: true, label: 'account@fake.test' })
    const saved = JSON.parse(readFileSync(join(t.garage, 'accounts', 'fake.json'), 'utf8'))
    expect(saved.expired).toEqual(['account'])
    // Check again, which reads every account again, doesn't bring it back either.
    const asked = t.statusReads()
    t.handle({ type: 'engines.detect' })
    await until(() => t.statusReads() >= asked + 2)
    await t.core.refreshAccounts()
    expect(t.account('account')).toMatchObject({ signedIn: false, expired: true })

    const reopened = start(t.garage)
    await reopened.core.refreshAccounts()
    expect(reopened.account('account')).toMatchObject({ signedIn: false, expired: true })
  })

  it('signs in again into the same folder, keeping the id and usage history', async () => {
    const t = start()
    await t.signIn()
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'account' })
    const dir = join(t.garage, 'accounts', 'fake', 'account')
    const usage = { windows: [{ kind: 'weekly', usedFraction: 0.5 }], at: '2030-01-01T00:00:00.000Z' }
    writeFileSync(join(dir, 'usage.json'), JSON.stringify(usage))
    await t.failTurn()

    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'account' })
    expect(t.accounts().login).toEqual({ accountId: 'account' })
    await until(() => t.accounts().login?.url !== undefined)
    t.handle({ type: 'account.code', engine: 'fake', code: 'ok' })
    await until(() => !t.accounts().login)

    expect(t.logins.at(-1)).toBe(dir)
    expect(t.accounts().accounts.map((a) => a.id)).toEqual(['default', 'account'])
    expect(t.account('account')).toMatchObject({ id: 'account', signedIn: true, label: 'account@fake.test' })
    expect(t.account('account').expired).toBeUndefined()
    expect(JSON.parse(readFileSync(join(dir, 'usage.json'), 'utf8'))).toEqual(usage)
    expect(JSON.parse(readFileSync(join(t.garage, 'accounts', 'fake.json'), 'utf8')).expired).toBeUndefined()
  })

  it('keeps the account and its folder when signing in again fails or is cancelled', async () => {
    const t = start()
    await t.signIn()
    t.handle({ type: 'account.use', engine: 'fake', accountId: 'account' })
    await t.failTurn()
    const dir = join(t.garage, 'accounts', 'fake', 'account')

    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'account' })
    await until(() => t.accounts().login?.url !== undefined)
    t.handle({ type: 'account.code', engine: 'fake', code: 'fail' })
    await until(() => t.accounts().login?.error !== undefined)
    expect(t.accounts().login?.accountId).toBe('account')
    // Try again: a new sign-in at once, with no Dismiss first.
    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'account' })
    expect(t.accounts().login).toEqual({ accountId: 'account' })
    await until(() => t.accounts().login?.url !== undefined)
    t.handle({ type: 'account.cancelLogin', engine: 'fake' })
    expect(existsSync(dir)).toBe(true)
    expect(t.account('account')).toMatchObject({ expired: true, signedIn: false })

    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'account' })
    t.handle({ type: 'account.cancelLogin', engine: 'fake' })
    expect(existsSync(dir)).toBe(true)
    expect(t.accounts().accounts.map((a) => a.id)).toEqual(['default', 'account'])
  })

  it('signs the Default account in again where the engine keeps its own login', async () => {
    const t = start()
    await t.failTurn()
    expect(t.account('default')).toMatchObject({ expired: true, signedIn: false })
    t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'default' })
    await until(() => t.accounts().login?.url !== undefined)
    t.handle({ type: 'account.code', engine: 'fake', code: 'ok' })
    await until(() => !t.accounts().login)
    expect(t.logins.at(-1)).toBeUndefined()
    expect(t.account('default')).toMatchObject({ signedIn: true, label: 'default@fake.test' })
    expect(existsSync(join(t.garage, 'accounts', 'fake', 'default'))).toBe(false)
  })

  it('refuses an API key account, and an unknown one', async () => {
    const t = start()
    t.handle({ type: 'account.addApiKey', engine: 'fake', key: 'sk-test-1234' })
    expect(() => t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'api-key' })).toThrow(/API key/)
    expect(() => t.handle({ type: 'account.signInAgain', engine: 'fake', accountId: 'nope' })).toThrow(/Unknown account/)
  })
})
