// The composer modes of messages sent while a turn runs (turn-queue.ts): one goes into the running turn only if that
// turn started in its mode. A mode here makes its turn read only, as Plan first does, and that's settled as the turn's
// session starts, so one let in later would have the agent plan while it can still edit.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { Adapter, ClientMessage, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const PLAN = 'plan\nplan'
let host: ExtensionHost | undefined
const plan: Extension = {
  id: 'plan',
  name: 'Plan',
  description: '',
  enabledByDefault: true,
  composerToggles: [{ id: 'plan', label: 'Plan first', prefix: 'PLAN FIRST.' }],
  onStart: (context) => void (host = context.host),
  onChatCreated: (_chat, context) => void (host = context.host),
  onWaitAction: (chat, answer, { host }) => void ('message' in answer && host.endWait(chat.id)),
  turnOptions: (chat, { host }) => (host.toggled(chat.id, 'plan') ? { readOnly: true } : undefined),
}

/** A turn running on an engine that takes steers in, and gives them back, only when the test says. */
async function running(first: { plan?: boolean } = {}) {
  let emit: (event: EngineEvent) => void = () => {}
  let has: string[] = []
  let asked: string[] = []
  const steered: string[] = []
  const readOnly: boolean[] = []
  const adapter: Adapter = {
    id: 'steer',
    steering: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, options, sessionEmit) {
      emit = sessionEmit
      has = []
      asked = []
      readOnly.push(options.readOnly === true)
      return {
        prompt: () => emit({ type: 'turn.started' }),
        steer: (id, text) => void (has.push(id), steered.push(text)),
        unsteer: (id) => void asked.push(id),
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-steer-modes-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const open = () => openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [plan] })
  let core = open()
  cleanups.push(() => core.close(true))
  const handle = (m: ClientMessage, said: CoreMessage[] = []) => core.handle(m, (reply) => said.push(reply))
  handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const queued = (text: string) => chat().queue.find((q) => q.text === text)!
  const send = (text: string, { plan = false, steer = true } = {}) => {
    if (plan) handle({ type: 'extension.toggle', chatId, extension: 'plan', toggle: 'plan', on: true })
    handle({ type: 'chat.send', chatId, text, steer })
  }
  const land = () => {
    for (const id of has.splice(0)) emit({ type: 'steer.landed', id })
  }
  // The engine drops what it was asked to give back.
  const giveBack = () => {
    for (const id of asked.splice(0)) {
      has = has.filter((h) => h !== id)
      emit({ type: 'steer.returned', id })
    }
  }
  const askBack = (text: string) => handle({ type: 'chat.unqueue', chatId, id: queued(text).id })
  const takeBack = (text: string) => {
    askBack(text)
    giveBack()
  }
  const end = async (error?: string) => {
    const turns = readOnly.length
    const goesOn = chat().queue.length > 0
    emit({ type: 'turn.completed', ...(error && { error }) })
    await until(() => (goesOn ? readOnly.length > turns : chat().status === 'idle'))
  }
  // The turn fails, and Try again runs it: whether it was read only.
  const tryAgain = async () => {
    await end('boom')
    const turns = readOnly.length
    handle({ type: 'chat.retry', chatId, entry: chat().entries.findLastIndex((e) => e.type === 'turn.completed') })
    await until(() => readOnly.length > turns)
    return readOnly.at(-1)
  }
  // Kothar quits, turn and all, and starts again: what waited goes.
  const restart = async () => {
    await core.close(true)
    host = undefined
    core = open()
    await core.refreshEngines()
    await until(() => host !== undefined)
    core.resume()
  }
  const stop = () => handle({ type: 'chat.interrupt', chatId })
  const rename = (name: string) => handle({ type: 'chat.rename', chatId, name })
  const hear = () => {
    const heard: CoreMessage[] = []
    core.onMessage((m) => heard.push(m))
    return heard
  }
  const planOff = () => host!.setToggle(chatId, 'plan', false)
  const edit = (id: string, more: { text?: string; hold?: boolean }) => handle({ type: 'chat.editQueued', chatId, id, ...more })
  // The modes each message was logged with.
  const logged = () => Object.fromEntries(chat().entries.flatMap((e) => (e.type === 'user.message' ? [[e.text, e.modes]] : [])))
  send('first', { ...first, steer: false })
  await until(() => readOnly.length === 1)
  return { handle, chat, chatId, queued, send, restart, stop, rename, hear, planOff, land, giveBack, askBack, takeBack, end, tryAgain, edit, logged, steered, readOnly, emit: (event: EngineEvent) => emit(event) }
}

describe('a message in a mode the running turn did not start in waits', () => {
  it('and goes as a turn of its own, read only from its start, as does Try again on it', async () => {
    const t = await running()
    t.send('planned', { plan: true })
    expect(t.steered).toEqual([])
    expect(t.queued('planned')).toMatchObject({ modes: [PLAN] })
    expect(t.queued('planned').steering).toBeUndefined()
    // The running turn is told nothing of it: Plan's hooks still see it out of the mode.
    expect(host!.toggled(t.chatId, 'plan')).toBe(false)
    expect(t.chat().turnModes).toBeUndefined()
    await t.end()
    expect(t.readOnly).toEqual([false, true])
    expect(t.logged()).toEqual({ first: undefined, planned: [PLAN] })
    expect(await t.tryAgain()).toBe(true)
  })

  it('also in a window told of a change to the chat during the turn, which still knows the turn takes messages', async () => {
    const t = await running()
    const heard = t.hear()
    t.rename('Renamed')
    expect(heard).toContainEqual(expect.objectContaining({ type: 'chat.updated' }))
    t.send('plain')
    t.send('planned', { plan: true })
    expect(t.steered).toEqual(['plain'])
    expect(t.queued('planned')).toMatchObject({ modes: [PLAN] })
    t.land()
    await t.end()
    expect(t.readOnly).toEqual([false, true])
  })

  it('while plain ones sent after it still go into the turn, out of the mode', async () => {
    const t = await running()
    t.send('planned', { plan: true })
    t.send('plain')
    expect(t.steered).toEqual(['plain'])
    t.land()
    expect(t.logged()).toEqual({ first: undefined, plain: undefined })
    // One the turn ends without goes together with it, in the mode.
    t.send('too late')
    await t.end()
    expect(t.readOnly).toEqual([false, true])
    expect(t.logged()).toEqual({ first: undefined, plain: undefined, 'too late': undefined, planned: [PLAN] })
  })

  it('also when the turn fails, is stopped, or Kothar quits during it', async () => {
    for (const how of ['fails', 'stopped', 'quit']) {
      const t = await running()
      t.send('planned', { plan: true })
      if (how === 'fails') await t.end('boom')
      else if (how === 'stopped') t.stop()
      else await t.restart()
      await until(() => t.readOnly.length === 2)
      expect(t.readOnly, how).toEqual([false, true])
      expect(t.logged(), how).toEqual({ first: undefined, planned: [PLAN] })
    }
  })

  it('and × takes its mode along: Try again on the plain turn stays plain, also after a restart', async () => {
    const t = await running()
    t.send('planned', { plan: true })
    t.askBack('planned')
    expect(t.chat().queue).toEqual([])
    expect(await t.tryAgain()).toBe(false)
    await t.end('boom')
    await t.restart()
    expect(await t.tryAgain()).toBe(false)
    expect(t.chat().turnModes).toBeUndefined()
  })

  it('and keeps its mode when it is edited, during the turn or past its end', async () => {
    for (const past of [false, true]) {
      const t = await running()
      t.send('planned', { plan: true })
      const { id } = t.queued('planned')
      t.edit(id, { hold: true })
      if (past) {
        t.emit({ type: 'turn.completed' })
        await until(() => t.chat().status === 'idle')
      }
      t.edit(id, { text: 'planned, better' })
      expect(t.steered).toEqual([])
      if (!past) await t.end()
      await until(() => t.readOnly.length === 2)
      expect(t.readOnly).toEqual([false, true])
      expect(t.logged()['planned, better']).toEqual([PLAN])
    }
  })

  it('also when the turn started in it and it was turned off since, as by approving the plan', async () => {
    const t = await running({ plan: true })
    t.send('steered', { plan: true })
    t.send('opened', { plan: true })
    const { id } = t.queued('opened')
    t.edit(id, { hold: true })
    t.giveBack()
    t.planOff()
    // Its edit is closed only now, so it no longer goes into the turn again.
    t.edit(id, { text: 'opened, better' })
    t.send('new', { plan: true })
    expect(t.steered).toEqual(['PLAN FIRST.\n\nsteered', 'PLAN FIRST.\n\nopened'])
    expect(t.chat().queue.map((q) => [q.text, q.steering === true])).toEqual([
      ['steered', true],
      ['opened, better', false],
      ['new', false],
    ])
    t.land()
    await t.end()
    expect(t.readOnly).toEqual([true, true])
    expect(t.logged()).toMatchObject({ 'opened, better': [PLAN], new: [PLAN] })
  })

  it('and still answers what an extension waits on the user for in the turn', async () => {
    for (const plan of [true, false]) {
      const t = await running()
      host!.wait(t.chatId, { text: 'Which one?', buttons: [{ id: 'a', label: 'A' }] })
      expect(t.chat().status).toBe('waiting')
      t.send('answer', { plan })
      expect(t.chat().waits ?? []).toEqual([])
      expect(t.chat().status).toBe('running')
      expect(t.steered).toEqual(plan ? [] : ['answer'])
      await t.end()
      expect(t.readOnly).toEqual([false, plan])
    }
  })
})

describe('a turn that started in the mode', () => {
  it('takes in messages in it, and is in it still once one is taken back', async () => {
    const t = await running({ plan: true })
    t.send('planned', { plan: true })
    expect(t.steered).toEqual(['PLAN FIRST.\n\nplanned'])
    t.takeBack('planned')
    t.send('plain')
    t.land()
    expect(t.logged()).toEqual({ first: [PLAN], plain: [PLAN] })
    expect(await t.tryAgain()).toBe(true)
  })

  it('logs one in it that the agent took in before or after it could be taken back', async () => {
    for (const saysBack of [false, true]) {
      const t = await running({ plan: true })
      t.send('planned', { plan: true })
      const { id } = t.queued('planned')
      t.askBack('planned')
      if (saysBack) t.giveBack()
      t.emit({ type: 'steer.landed', id })
      expect(t.logged().planned).toEqual([PLAN])
      expect(await t.tryAgain()).toBe(true)
    }
  })

  it('takes an edited one in again', async () => {
    const t = await running({ plan: true })
    t.send('planned', { plan: true })
    const { id } = t.queued('planned')
    t.edit(id, { hold: true })
    t.giveBack()
    t.edit(id, { text: 'planned, better' })
    t.land()
    expect(t.logged()['planned, better']).toEqual([PLAN])
    expect(t.readOnly).toEqual([true])
  })
})

describe('the mode is on', () => {
  it('for every waiting message that goes together with one in it, and not once that one is taken back', async () => {
    const t = await running()
    t.send('plain', { steer: false })
    t.send('planned', { plan: true, steer: false })
    await t.end()
    expect(t.readOnly).toEqual([false, true])
    expect(await t.tryAgain()).toBe(true)
    t.send('plain again', { steer: false })
    t.send('planned again', { plan: true, steer: false })
    t.askBack('planned again')
    await t.end()
    expect(t.readOnly).toEqual([false, true, true, false])
  })
})

describe('a message sent with modes of its own, as one held while offline is', () => {
  const picked = (t: Awaited<ReturnType<typeof running>>) => t.chat().toggles?.plan?.plan === true
  const pick = (t: Awaited<ReturnType<typeof running>>, on = true) =>
    t.handle({ type: 'extension.toggle', chatId: t.chatId, extension: 'plan', toggle: 'plan', on })

  it('goes in those, whatever is picked when it arrives, which stays picked', async () => {
    const t = await running()
    await t.end()
    pick(t)
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'plain', draft: true, modes: [] })
    await until(() => t.readOnly.length === 2)
    expect(picked(t)).toBe(true)
    await t.end()
    pick(t, false)
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'planned', draft: true, modes: [PLAN] })
    await until(() => t.readOnly.length === 3)
    expect(picked(t)).toBe(false)
    expect(t.readOnly).toEqual([false, false, true])
    expect(t.logged()).toEqual({ first: undefined, plain: undefined, planned: [PLAN] })
  })

  it('and one that waited goes in none, whatever is picked by the time its turn starts', async () => {
    const t = await running()
    t.send('waits', { steer: false })
    pick(t)
    await t.end()
    expect(t.readOnly).toEqual([false, false])
    expect(picked(t)).toBe(true)
  })

  it('waits when it steers into a turn that did not start in them', async () => {
    const t = await running()
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'planned', steer: true, draft: true, modes: [PLAN] })
    expect(t.steered).toEqual([])
    expect(t.queued('planned')).toMatchObject({ modes: [PLAN] })
    await t.end()
    expect(t.readOnly).toEqual([false, true])
  })

  it('comes back with them when it is refused, and what is picked is left alone', async () => {
    const t = await running()
    await t.end()
    t.handle({ type: 'engine.setEnabled', engine: 'steer', enabled: false })
    const said: CoreMessage[] = []
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'planned', draft: true, modes: [PLAN] }, said)
    expect(said).toMatchObject([{ type: 'chat.refused', text: 'planned', modes: [PLAN] }])
    expect(picked(t)).toBe(false)
  })

  it('never runs without one that is off or gone: it comes back instead', async () => {
    const t = await running()
    await t.end()
    const said: CoreMessage[] = []
    t.handle({ type: 'chat.send', chatId: t.chatId, text: 'planned', draft: true, modes: ['gone\nplan'] }, said)
    expect(said).toMatchObject([{ type: 'chat.refused', text: 'planned', error: expect.stringContaining('Not sent') }])
    expect(t.readOnly).toEqual([false])
    expect(t.chat().queue).toEqual([])
  })
})
