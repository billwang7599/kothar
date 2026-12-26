// /usage typed on its own: run on the chat's engine and account with no turn, logged as a card that memory leaves
// out, and the account's limits updated from it. Only when the user sends it.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { mergeWindows } from './accounts.ts'
import { openCore, type Core } from './core.ts'
import { messagesOf } from './memory.ts'
import type { Adapter, CoreMessage, LimitsReport } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const REPORT: LimitsReport = {
  text: 'Current session: 30% used\nCurrent week (all models): 90% used',
  limits: [
    { label: 'Current session', usedFraction: 0.3, window: { kind: 'short', usedFraction: 0.3, resetsAt: '2099-01-01T00:00:00.000Z' } },
    { label: 'Current week (all models)', usedFraction: 0.9, window: { kind: 'weekly', usedFraction: 0.9 } },
  ],
}

type Said = LimitsReport | undefined | Error
function start({ usage }: { usage?: (accountDir?: string) => Said | Promise<Said> } = { usage: () => REPORT }) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-usagecmd-')))
  dirs.push(garage)
  const asked: (string | undefined)[] = []
  const fake = createFakeAdapter([{ type: 'turn.started' }, { type: 'text.completed', text: 'Hi' }, { type: 'turn.usage', usage: { inputTokens: 1200, outputTokens: 80 } }, { type: 'turn.completed' }], 0, {
    ...(usage && {
      usage: ({ accountDir }: { accountDir?: string }) => {
        asked.push(accountDir)
        return usage(accountDir)
      },
    }),
  })
  const turns: string[] = []
  const adapter: Adapter = {
    ...fake,
    start(machine, options, emit) {
      const session = fake.start(machine, options, emit)
      return { ...session, prompt: (text, images) => (turns.push(text), session.prompt(text, images)) }
    },
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const accounts = () => core.accounts().find((a) => a.engine === 'fake')!
  const reports = () => chat().entries.filter((e) => e.type === 'usage.report')
  const send = (text: string) => handle({ type: 'chat.send', chatId, text })
  return { core, handle, chatId, chat, accounts, reports, send, asked, turns, messages }
}

// The turn has ended, not just its reply: the fake engine reports what the turn used after its text, so waiting for the
// text alone could send /usage before that usage was saved.
const turnDone = (t: ReturnType<typeof start>) =>
  t.chat().entries.some((e) => e.type === 'text.completed') && t.chat().status === 'idle'

describe('/usage', () => {
  it('runs the engine’s usage command instead of a turn, and logs what it said', async () => {
    const t = start()
    await t.core.refreshEngines()
    expect(t.core.engines().find((e) => e.id === 'fake')?.usageCommand).toBe(true)
    t.send('  /usage \n')
    await until(() => t.reports().length === 1)
    expect(t.reports()[0]).toMatchObject({ type: 'usage.report', engine: 'fake', engineName: 'Fake', account: 'default', report: REPORT })
    expect(t.turns).toEqual([])
    expect(t.chat().entries.some((e) => e.type === 'user.message' || e.type === 'turn.started')).toBe(false)
    expect(t.chat().status).toBe('idle')
    // The window saw it being checked, then done.
    const checks = t.messages.filter((m) => m.type === 'chat.usageCheck')
    expect(checks.map((m) => m.type === 'chat.usageCheck' && m.checking)).toEqual([true, false])
  })

  it('updates the limits of the account the chat runs on, and only that one', async () => {
    const t = start({ usage: (dir) => (dir ? { ...REPORT, limits: [REPORT.limits[0]!] } : REPORT) })
    await t.core.refreshEngines()
    t.handle({ type: 'account.addApiKey', engine: 'fake', key: 'sk-test-1234' })
    await until(() => t.accounts().accounts.length === 2)
    const other = t.accounts().accounts.find((a) => a.id !== 'default')!
    t.handle({ type: 'account.use', engine: 'fake', accountId: other.id })
    await until(() => t.accounts().active === other.id)
    t.send('/usage')
    await until(() => t.reports().length === 1)
    expect(basename(t.asked[0]!)).toBe(other.id)
    const account = (id: string) => t.accounts().accounts.find((a) => a.id === id)!
    expect(account(other.id).limits?.windows).toEqual([{ ...REPORT.limits[0]!.window, at: expect.any(String) }])
    expect(account('default').limits).toBeUndefined()
    expect(t.reports()[0]).toMatchObject({ account: other.id })
  })

  it('logs why when the command fails, and the chat carries on', async () => {
    const t = start({ usage: () => new Error('Not logged in · Please run /login') })
    await t.core.refreshEngines()
    t.send('/usage')
    await until(() => t.reports().length === 1)
    expect(t.reports()[0]).toMatchObject({ error: 'Not logged in · Please run /login' })
    expect(t.reports()[0]).not.toHaveProperty('report')
    expect(t.accounts().accounts[0]!.limits).toBeUndefined()
    t.send('Hello')
    await until(() => turnDone(t))
  })

  it('logs the text as it is when no limit could be read, and leaves the account’s limits alone', async () => {
    const text = 'You are currently using an API key.'
    const t = start({ usage: () => ({ limits: [], text }) })
    await t.core.refreshEngines()
    t.send('/usage')
    await until(() => t.reports().length === 1)
    expect(t.reports()[0]).toMatchObject({ report: { limits: [], text } })
    expect(t.accounts().accounts[0]!.limits).toBeUndefined()
  })

  it('on an engine with no usage command, says it reports no limits, with what the chat has used: never a turn', async () => {
    const t = start({})
    await t.core.refreshEngines()
    expect(t.core.engines().find((e) => e.id === 'fake')?.usageCommand).toBeUndefined()
    t.send('Hello')
    await until(() => turnDone(t))
    t.send('/usage')
    await until(() => t.reports().length === 1)
    expect(t.turns).toHaveLength(1)
    const report = t.reports()[0]!
    expect(report).toMatchObject({ type: 'usage.report', engine: 'fake', engineName: 'Fake', noLimits: 'engine' })
    expect(report).not.toHaveProperty('report')
    expect(report).not.toHaveProperty('error')
    // The demo turn reported usage; the card shows what the chat had used by then.
    expect(report.type === 'usage.report' && report.used).toMatchObject({ inputTokens: 1200, outputTokens: 80 })
    expect(t.accounts().accounts[0]!.limits).toBeUndefined()
  })

  it('says so when the engine has no limits for this account (an API key)', async () => {
    const t = start({ usage: () => undefined })
    await t.core.refreshEngines()
    t.send('/usage')
    await until(() => t.reports().length === 1)
    expect(t.reports()[0]).toMatchObject({ noLimits: 'account' })
    expect(t.reports()[0]).not.toHaveProperty('used')
    expect(t.turns).toEqual([])
  })

  it('is a normal message with more than /usage in it', async () => {
    const u = start()
    await u.core.refreshEngines()
    u.send('/usage please')
    await until(() => u.turns.length === 1)
    expect(u.asked).toEqual([])
    expect(u.reports()).toEqual([])
  })

  it('never runs unless the user sends it', async () => {
    const t = start()
    await t.core.refreshEngines()
    t.send('Hello')
    await until(() => turnDone(t))
    await t.core.refreshEngines()
    expect(t.asked).toEqual([])
  })

  it('runs once for two sends while it’s still checking', async () => {
    let finish = (_: Said) => {}
    const pending = new Promise<Said>((resolve) => (finish = resolve))
    const u = start({ usage: () => pending })
    await u.core.refreshEngines()
    u.send('/usage')
    u.send('/usage')
    finish(REPORT)
    await until(() => u.reports().length === 1)
    expect(u.asked).toHaveLength(1)
  })

  it('stays out of the agent’s memory', async () => {
    const t = start()
    await t.core.refreshEngines()
    t.send('/usage')
    await until(() => t.reports().length === 1)
    t.send('Hello')
    await until(() => turnDone(t))
    const memory = messagesOf(t.chat().entries)
    expect(memory.map((m) => m.kind)).toEqual(['user', 'talk'])
    expect(JSON.stringify(memory)).not.toContain('Current session')
    expect(t.turns.at(-1)).not.toContain('Current session')
  })
})

describe('merging what the engines said about an account’s limits', () => {
  const NOW = '2026-12-26T16:00:00.000Z'
  const EARLIER = '2026-12-24T16:00:00.000Z'
  const week = '2026-12-30T06:00:00.000Z'

  it('never keeps an old percent on a newer report that has none', () => {
    const old = [{ kind: 'weekly' as const, usedFraction: 0.03, resetsAt: week, at: EARLIER }]
    expect(mergeWindows(old, [{ kind: 'weekly', status: 'warning', resetsAt: week }], NOW)).toEqual([{ kind: 'weekly', status: 'warning', resetsAt: week, at: NOW }])
  })

  it('replaces only the windows reported, each keeping when it was', () => {
    const fable = { kind: 'weeklyModel' as const, label: 'Weekly, Fable', usedFraction: 0.1, at: EARLIER }
    const merged = mergeWindows([{ kind: 'short', usedFraction: 0.3, at: EARLIER }, fable], [
      { kind: 'short', usedFraction: 0.04 },
      { kind: 'weeklyModel', label: 'Weekly, Other', usedFraction: 0.5 },
    ], NOW)
    expect(merged).toEqual([fable, { kind: 'short', usedFraction: 0.04, at: NOW }, { kind: 'weeklyModel', label: 'Weekly, Other', usedFraction: 0.5, at: NOW }])
  })

  it('takes a model’s limit the engine didn’t name as the one it named before, and once named drops the unnamed one', () => {
    const fable = { kind: 'weeklyModel' as const, label: 'Weekly, Fable', usedFraction: 0.1 }
    const unnamed = { kind: 'weeklyModel' as const, usedFraction: 0.2 }
    expect(mergeWindows([{ ...fable, at: EARLIER }], [unnamed], NOW)).toEqual([{ ...fable, usedFraction: 0.2, at: NOW }])
    expect(mergeWindows([{ ...unnamed, at: EARLIER }], [fable], NOW)).toEqual([{ ...fable, at: NOW }])
    expect(mergeWindows([], [unnamed], NOW)).toEqual([{ ...unnamed, at: NOW }])
  })

  it('ignores a late report about a period that’s over, but takes a lower percent for the one that runs', () => {
    const now = [{ kind: 'short' as const, usedFraction: 0.04, resetsAt: '2026-12-26T21:00:00.000Z', at: EARLIER }]
    expect(mergeWindows(now, [{ kind: 'short', usedFraction: 0.97, resetsAt: '2026-12-26T15:59:00.000Z' }], NOW)).toEqual(now)
    expect(mergeWindows(now, [{ kind: 'short', usedFraction: 0.01, resetsAt: '2026-12-26T21:00:00.000Z' }], NOW)[0]).toMatchObject({ usedFraction: 0.01, at: NOW })
  })

  it('keeps a percent a chat reported while /usage was being checked', () => {
    const heard = [{ kind: 'weekly' as const, usedFraction: 0.93, resetsAt: week, at: '2026-12-26T15:59:58.000Z' }]
    const answer = [{ kind: 'weekly' as const, usedFraction: 0.92, resetsAt: week }]
    expect(mergeWindows(heard, answer, NOW, '2026-12-26T15:59:55.000Z')).toEqual(heard)
    expect(mergeWindows(heard, answer, NOW, '2026-12-26T15:59:59.000Z')[0]).toMatchObject({ usedFraction: 0.92 })
    // Only words were heard meanwhile: the answer's percent says more.
    const words = [{ kind: 'weekly' as const, status: 'warning' as const, at: '2026-12-26T15:59:58.000Z' }]
    expect(mergeWindows(words, answer, NOW, '2026-12-26T15:59:55.000Z')[0]).toMatchObject({ usedFraction: 0.92 })
  })
})
