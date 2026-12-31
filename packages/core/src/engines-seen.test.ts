// What engines answered at the last start (engines-seen.ts), and a start that opens on it (core.ts askEngines, main.ts).
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { type Detected, enginesSeenFile, openEnginesSeen } from './engines-seen.ts'
import { landSaves } from './safe-save.ts'
import { saveQueue } from './queue-store.ts'
import type { AccountStatus, Adapter, CoreMessage, EngineStatus } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-engines-seen-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const READY: EngineStatus = { installed: true, signedIn: true, detail: 'v1', models: ['small', 'large'], defaultModel: 'small' }
const MISSING: EngineStatus = { installed: false, signedIn: false }

/** An engine that answers when the test says so. */
function engine(id: string) {
  const answers: ((status: EngineStatus) => void)[] = []
  const adapter: Adapter = { ...createFakeAdapter(), id, detect: () => new Promise((resolve) => answers.push(resolve)) }
  return { adapter, answer: (status: EngineStatus) => answers.splice(0).forEach((give) => give(status)) }
}

/** A core on garage whose engines have just been asked. on: the ones switched on. */
function start(garage: string, engines: { adapter: Adapter }[], on: string[]) {
  const core = openCore({ garage, adapters: engines.map((e) => e.adapter), defaultEngine: engines[0]!.adapter.id, machine: sandboxingMachine })
  cleanups.push(() => core.close(true))
  for (const id of on) core.setEngineEnabled(id, true)
  const heard: CoreMessage[] = []
  core.onMessage((message) => heard.push(message))
  const asked = core.askEngines()
  let known = false
  void asked.known.then(() => (known = true))
  return { core, heard, asked, isKnown: () => known }
}

/** Lets everything that waits on nothing but promises run. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A first start, in which every engine gave this answer. */
async function firstStart(garage: string, answers: Record<string, EngineStatus>, on: string[]) {
  const engines = Object.keys(answers).map(engine)
  const { core, asked } = start(garage, engines, on)
  engines.forEach((e) => e.answer(answers[e.adapter.id]!))
  await asked.answered
  await core.close(true)
  landSaves()
}

it('waits for every engine the first time, then opens on what they answered', async () => {
  const garage = tempDir()
  const [one, two] = [engine('one'), engine('two')]
  const first = start(garage, [one, two], ['one'])
  one.answer(READY)
  await settled()
  expect(first.isKnown()).toBe(false)
  two.answer(MISSING)
  await first.asked.answered
  await first.core.close(true)
  landSaves()

  const again = start(garage, [engine('one'), engine('two')], ['one'])
  await again.asked.known
  expect(again.core.engines()).toMatchObject([
    { id: 'one', enabled: true, installed: true, signedIn: true, models: [{ id: 'small' }, { id: 'large' }], defaultModel: 'small' },
    { id: 'two', enabled: false, installed: false },
  ])
})

it('takes in what an engine answers now, and keeps that for the next start', async () => {
  const garage = tempDir()
  await firstStart(garage, { one: READY }, ['one'])
  const one = engine('one')
  const { core, heard, asked } = start(garage, [one], ['one'])
  await asked.known
  one.answer({ ...READY, models: ['newer'], defaultModel: 'newer' })
  await asked.answered
  expect(heard).toContainEqual(expect.objectContaining({ type: 'engine.updated', engine: expect.objectContaining({ models: [{ id: 'newer', label: 'newer' }] }) }))
  expect(core.engines()[0]!.defaultModel).toBe('newer')
  await core.close(true)
  landSaves()
  expect(openEnginesSeen(garage).last().get('one')?.defaultModel).toBe('newer')
})

it.each([
  ['not installed', MISSING],
  ['signed out', { ...READY, signedIn: false }],
])('waits for an engine that is on and was %s, so a window never opens on that and takes it back', async (_what, before) => {
  const garage = tempDir()
  await firstStart(garage, { one: READY, two: before }, ['one', 'two'])
  const two = engine('two')
  const { core, asked, isKnown } = start(garage, [engine('one'), two], ['one', 'two'])
  await settled()
  expect(isKnown()).toBe(false)
  two.answer(READY)
  await asked.known
  expect(core.engines()[1]).toMatchObject({ installed: true, signedIn: true })
})

it('waits for every engine while none is on, as setup lists them all', async () => {
  const garage = tempDir()
  await firstStart(garage, { one: READY }, [])
  const { isKnown } = start(garage, [engine('one')], [])
  await settled()
  expect(isKnown()).toBe(false)
})

it('waits for an engine it has not met before', async () => {
  const garage = tempDir()
  await firstStart(garage, { one: READY }, ['one'])
  const { isKnown } = start(garage, [engine('one'), engine('new')], ['one'])
  await settled()
  expect(isKnown()).toBe(false)
})

it.each(['at the start', 'by Check again'])('does not take an engine asked %s and cut off by a quit for one that is not installed', async (when) => {
  const garage = tempDir()
  await firstStart(garage, { one: READY }, ['one'])
  const one = engine('one')
  const { core, asked } = start(garage, [one], ['one'])
  await asked.known
  if (when === 'by Check again') {
    one.answer(READY)
    await asked.answered
    core.handle({ type: 'engines.detect' }, () => {})
  }
  const closed = core.close(true)
  one.answer(MISSING)
  await Promise.all([closed, asked.answered])
  await settled()
  landSaves()
  expect(openEnginesSeen(garage).last().get('one')).toMatchObject({ installed: true, signedIn: true })
})

it('keeps queued messages waiting while engines are asked, even when Kothar comes back online', async () => {
  const garage = tempDir()
  const one = engine('one')
  const first = start(garage, [one], ['one'])
  first.core.setWorkFolder(tempDir())
  one.answer(READY)
  await first.asked.answered
  first.core.handle({ type: 'chat.create', name: 'Work', folders: [tempDir()] }, () => {})
  const { id } = first.core.chats().find((chat) => chat.name === 'Work')!
  await first.core.close(true)
  landSaves()
  saveQueue(join(garage, 'chats', id), [{ id: 'q1', text: 'Go on', byUser: true }])

  const later = engine('one')
  const { core, heard, asked } = start(garage, [later], ['one'])
  await asked.known
  const window = () => {}
  const report = (online: boolean) => core.handle({ type: 'connectivity.report', online }, window)
  report(false)
  report(true)
  await settled()
  const ran = () => heard.some((message) => message.type === 'chat.status' && message.chatId === id && message.status === 'running')
  expect(ran()).toBe(false)
  later.answer(READY)
  await asked.answered
  core.resume()
  await until(ran)
})

const ANSWER: Detected = { installed: true, signedIn: true, models: [{ id: 'small', label: 'Small', thinking: ['low'] }], thinking: ['low', 'high'] }

it('writes nothing when nothing changed', () => {
  const garage = tempDir()
  openEnginesSeen(garage).keep(new Map([['one', ANSWER]]))
  landSaves()
  const seen = openEnginesSeen(garage)
  expect(seen.last()).toEqual(new Map([['one', ANSWER]]))
  rmSync(enginesSeenFile(garage))
  seen.keep(seen.last())
  landSaves()
  expect(existsSync(enginesSeenFile(garage))).toBe(false)
})

it('leaves out an answer that does not read whole, and starts over from a damaged file', () => {
  const garage = tempDir()
  const file = enginesSeenFile(garage)
  writeFileSync(file, JSON.stringify({ one: ANSWER, two: { installed: true }, three: { ...ANSWER, models: ['small'] }, four: { ...ANSWER, thinking: ['endless'] }, five: null }))
  expect([...openEnginesSeen(garage).last().keys()]).toEqual(['one'])
  writeFileSync(file, '{"one": {"inst')
  const seen = openEnginesSeen(garage)
  expect(seen.last().size).toBe(0)
  seen.keep(new Map([['one', ANSWER]]))
  landSaves()
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ one: ANSWER })
})

/** An engine that counts how often it's asked for its status and its accounts', and answers at once. */
function counted(id: string, status: EngineStatus = READY) {
  const asks = { engine: 0, account: 0 }
  const adapter: Adapter = {
    ...createFakeAdapter(),
    id,
    detect: async () => (asks.engine++, status),
    accounts: { status: async () => (asks.account++, { signedIn: status.signedIn, label: 'me@home.test' }), login: () => ({ submitCode() {}, cancel() {} }), logout: async () => {}, apiKeys: true },
  }
  return { asks, adapter, answer: () => {} }
}

describe('an engine that is off', () => {
  it('is not asked at a start, and reads as it last answered', async () => {
    const garage = tempDir()
    await firstStart(garage, { one: READY, two: READY }, ['one'])
    const [one, two] = [counted('one'), counted('two')]
    const { core, asked } = start(garage, [one, two], ['one'])
    await asked.answered
    expect(one.asks).toEqual({ engine: 1, account: 1 })
    expect(two.asks).toEqual({ engine: 0, account: 0 })
    expect(core.engines()[1]).toMatchObject({ enabled: false, installed: true, signedIn: true, models: [{ id: 'small' }, { id: 'large' }] })
    await core.close(true)
    landSaves()
    expect(openEnginesSeen(garage).last().get('two')).toMatchObject({ installed: true, signedIn: true })
  })

  it('is asked the moment it is turned on, and every window hears its real state', async () => {
    const garage = tempDir()
    await firstStart(garage, { one: READY, two: READY }, ['one'])
    const two = counted('two', { ...READY, signedIn: false })
    const { core, heard, asked } = start(garage, [counted('one'), two], ['one'])
    await asked.answered
    core.handle({ type: 'engine.setEnabled', engine: 'two', enabled: true }, () => {})
    await until(() => heard.some((m) => m.type === 'engine.updated' && m.engine.id === 'two' && m.engine.enabled && !m.engine.signedIn))
    await until(() => core.accounts()[1]!.accounts[0]!.signedIn === false)
    expect(two.asks).toEqual({ engine: 1, account: 1 })
    core.handle({ type: 'engine.setEnabled', engine: 'two', enabled: false }, () => {})
    await settled()
    expect(two.asks).toEqual({ engine: 1, account: 1 })
  })

  it('does not hold up the others’ accounts when it is turned on while they are read', async () => {
    const garage = tempDir()
    await firstStart(garage, { one: READY, two: READY }, ['one'])
    const one = counted('one')
    let answer = (_: AccountStatus) => {}
    one.adapter.accounts!.status = () => new Promise((resolve) => (answer = resolve))
    const { core, asked } = start(garage, [one, counted('two')], ['one'])
    await asked.answered
    core.handle({ type: 'engine.setEnabled', engine: 'two', enabled: true }, () => {})
    await until(() => core.accounts()[1]!.accounts[0]!.signedIn === true)
    answer({ signedIn: true, label: 'late@home.test' })
    await until(() => core.accounts()[0]!.accounts[0]!.label === 'late@home.test')
  })

  it('is asked at a start while it was not installed, so one installed since shows', async () => {
    const garage = tempDir()
    await firstStart(garage, { one: READY, two: MISSING }, ['one'])
    const { core, asked } = start(garage, [counted('one'), counted('two')], ['one'])
    await asked.answered
    expect(core.engines()[1]).toMatchObject({ enabled: false, installed: true, signedIn: true })
  })

  it('is asked at every start while none is on, as setup lists them all', async () => {
    const garage = tempDir()
    await firstStart(garage, { one: READY }, [])
    const one = counted('one')
    await start(garage, [one], []).asked.answered
    expect(one.asks).toEqual({ engine: 1, account: 1 })
  })

  it('does not read as signed out on an account added in Kothar', async () => {
    const garage = tempDir()
    await firstStart(garage, { one: READY, two: { ...READY, signedIn: false } }, ['one'])
    const before = start(garage, [counted('one'), counted('two')], ['one'])
    before.core.handle({ type: 'account.addApiKey', engine: 'two', key: 'test-key' }, () => {})
    before.core.handle({ type: 'account.use', engine: 'two', accountId: 'api-key' }, () => {})
    await before.core.close(true)
    landSaves()
    const { core, asked } = start(garage, [counted('one'), counted('two')], ['one'])
    await asked.answered
    const { active, accounts } = core.accounts()[1]!
    expect(accounts.find((a) => a.id === active)).toMatchObject({ id: 'api-key', signedIn: true })
  })
})
