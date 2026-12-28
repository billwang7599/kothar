// Reconnect's pause for a usage limit: a turn that ends at the account's limit, with nothing else taking it past it,
// waits until the time the engine said the limit resets and continues then, across a restart and a Mac's sleep.
// Last night every subagent stopped at 6:15 AM, the limit reset at 7:30 and they sat idle until 12:29 PM.
// The clock is the test's (Reconnect's now); its timer re-reads it every few ms (clockCheckMs), so moving the clock
// past the time is what a Mac waking after it looks like. No test sleeps: each waits for the thing itself.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { createFakeAdapter, type FakeStep } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { CONTINUE_PROMPT, createReconnect, LIMIT_FILE, LIMIT_MAX_TRIES, LIMIT_PAUSE, LIMIT_PROMPT, type LimitPause, reasonOf } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const START = Date.parse('2026-12-19T06:15:00Z')
const RESET = '2026-12-19T07:30:00Z'
const MARGIN = 60_000
const FIRST = 1_000
const CAP = 3_000
const HANDOVER = 5_000

const replied: FakeStep[] = [{ type: 'text.completed', text: 'Done' }]
// A turn that ran into the account's usage limit, as Claude Code's adapter reports one: the limit (with when it resets,
// if the engine said), then the turn's end with the error labelled rate_limit.
const limited = (resetsAt: string | null = RESET): FakeStep[] => [
  { type: 'text.completed', text: 'Half done' },
  { type: 'limit.reached', message: 'The account’s 5-hour usage limit is reached', ...(resetsAt && { resetsAt }) },
  { type: 'turn.completed', error: 'Claude AI usage limit reached', errorKind: 'rate_limit' },
]

type Boot = { garage?: string; clock?: { now: number; reads: number }; withReconnect?: boolean; more?: Extension[] }

// One Kothar on a garage; boot again on the same garage for a restart. The clock counts its reads, so a test can wait
// for Reconnect's timer to have looked several times and seen nothing to do.
async function boot({ garage, clock = { now: START, reads: 0 }, withReconnect = true, more = [] }: Boot = {}) {
  const plans: FakeStep[][] = []
  const prompts: string[] = []
  const extension = createReconnect({
    now: () => (clock.reads++, clock.now),
    limitMarginMs: MARGIN,
    limitFirstMs: FIRST,
    limitCapMs: CAP,
    clockCheckMs: 2,
    handoverMs: HANDOVER,
  })
  let host: ExtensionHost | undefined
  const helper: Extension = { id: 'helper', name: 'Helper', description: '', enabledByDefault: true }
  helper.onStart = (context) => void (host = context.host)
  helper.onChatCreated = (_chat, context) => void (host = context.host)
  const dir = garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-limit-')))
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: dir, KOTHAR_WORK: join(dir, 'work'), KOTHAR_PORT: '0' }
  const base = createFakeAdapter(() => plans.shift() ?? replied, 0)
  const fake: typeof base = {
    ...base,
    start(machine, options, emit) {
      const session = base.start(machine, options, emit)
      return { ...session, prompt: (text, images) => (prompts.push(text), session.prompt(text, images)) }
    },
  }
  const extensions = [...(withReconnect ? [extension] : []), helper, ...more]
  const kothar = await startCore({ env, adapters: [fake], extensions, machine: sandboxingMachine, onlineRetryMs: 5 })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await kothar.close(true)
  }
  cleanups.push(close)
  if (!garage) cleanups.unshift(() => rmSync(dir, { recursive: true, force: true }))
  const { core } = kothar
  const handle = (message: Parameters<typeof core.handle>[0]) => core.handle(message, () => {})
  const notified: string[] = []
  core.onMessage((m) => m.type === 'notify' && notified.push(m.title))
  if (!core.chats().some((c) => c.name === 'Space')) handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().find((c) => c.name === 'Space')!.id
  const chatOf = (id: string) => core.chats().find((c) => c.id === id)
  const chat = () => chatOf(chatId)!
  const shown = (id = chatId) =>
    chatOf(id)!.entries.flatMap((e) => {
      if (e.type === 'user.message') return [`> ${e.text}`]
      if (e.type === 'worker.report') return [`[report] ${e.text}${e.error ? ` (${e.error})` : ''}`]
      return e.type === 'extension.note' || e.type === 'text.completed' ? [e.text] : []
    })
  const settled = (id = chatId) => until(() => chatOf(id)?.status === 'idle' && !chatOf(id)!.queue.length)
  const send = (text: string, id = chatId) => handle({ type: 'chat.send', chatId: id, text })
  const saved = (): Record<string, { at: number; known: boolean; tries: number }> => {
    const file = join(dir, 'extensions', 'reconnect', LIMIT_FILE)
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  }
  const heldFile = (id = chatId) => join(dir, 'chats', id, 'held.json')
  // Reconnect's timer has read the clock n more times: it looked, and (if nothing ran) found it isn't time yet.
  const looked = async (n = 5) => {
    const from = clock.reads
    await until(() => clock.reads >= from + n)
  }
  const resumes = () => prompts.filter((p) => p.includes(LIMIT_PROMPT)).length
  // Another space paused until much later, so Reconnect's timer keeps reading the clock (looked) after the chat under
  // test has no wait left: the proof that time went by and nothing woke it.
  const sentinel = async () => {
    handle({ type: 'chat.create', name: 'Other' })
    const id = core.chats().find((c) => c.name === 'Other')!.id
    plans.push(limited('2026-12-21T00:00:00Z'))
    send('Elsewhere', id)
    await until(() => chatOf(id)?.status === 'waiting')
    return id
  }
  const pausedWait = (id = chatId) => chatOf(id)?.waits?.find((w) => w.extension === 'reconnect')
  return { garage: dir, clock, plans, prompts, core, handle, chatId, chatOf, chat, shown, settled, send, saved, heldFile, looked, resumes, sentinel, pausedWait, notified, close, host: () => host! }
}

it('reads a usage limit as a reason to wait', () => {
  expect(reasonOf('rate_limit')).toBe('limit')
})

it('a limit stop pauses the chat until the reset, says when, and resumes then with what it was doing', async () => {
  const t = await boot()
  t.plans.push(limited())
  t.send('Build it')
  await until(() => t.chat().status === 'waiting')
  // One calm line: it goes on by itself, so nothing asks the user, and it survives a restart.
  const wait = t.pausedWait()!
  expect(wait.text).toMatch(/^Paused for usage limit · resumes at \d{1,2}:\d{2}\s?[AP]M$/)
  expect(wait.goesOn).toBe(true)
  expect(wait.keep).toBe(true)
  expect(wait.buttons.map((b) => b.label)).toEqual(['Resume now', 'Cancel'])
  expect(t.saved()[t.chatId]).toEqual({ at: Date.parse(RESET) + MARGIN, known: true, tries: 0 })
  expect(existsSync(t.heldFile())).toBe(true)

  // Just before the reset and its margin: the timer looks again and again, and nothing runs.
  t.clock.now = Date.parse(RESET) + MARGIN - 1
  await t.looked()
  expect(t.prompts).toHaveLength(1)
  expect(t.chat().status).toBe('waiting')

  t.clock.now = Date.parse(RESET) + MARGIN
  await until(() => t.prompts.length === 2)
  await t.settled()
  expect(t.prompts[1]).toContain(LIMIT_PROMPT)
  expect(t.prompts[1]).toContain('Half done')
  expect(t.shown()).toEqual(['> Build it', 'Half done', 'Usage limit reset, continued', 'Done'])
  expect(t.saved()).toEqual({})
  expect(existsSync(t.heldFile())).toBe(false)
  expect(t.chat().waits ?? []).toEqual([])
})

it('a message from the user before the reset cancels the wake and runs instead', async () => {
  const t = await boot()
  t.plans.push(limited())
  t.send('Build it')
  await until(() => t.chat().status === 'waiting')
  t.send('Never mind, do this')
  await t.settled()
  expect(t.saved()[t.chatId]).toBeUndefined()
  await t.sentinel()
  // Past the reset, nothing wakes: the user's message took its place.
  t.clock.now = Date.parse(RESET) + 2 * MARGIN
  await t.looked()
  expect(t.resumes()).toBe(0)
  expect(t.shown()).toEqual(['> Build it', 'Half done', '> Never mind, do this', 'Done'])
})

it('Stop before the reset cancels the wake', async () => {
  const t = await boot()
  t.plans.push(limited())
  t.send('Build it')
  await until(() => t.chat().status === 'waiting')
  t.handle({ type: 'chat.interrupt', chatId: t.chatId })
  expect(t.chat().status).toBe('idle')
  expect(t.saved()).toEqual({})
  expect(existsSync(t.heldFile())).toBe(false)
  await t.sentinel()
  t.clock.now = Date.parse(RESET) + 2 * MARGIN
  await t.looked()
  expect(t.prompts.filter((p) => p.includes('Build it') || p.includes(LIMIT_PROMPT))).toHaveLength(1)
  expect(t.resumes()).toBe(0)
})

it('Cancel ends the turn as it is; Resume now resumes at once', async () => {
  const t = await boot()
  t.plans.push(limited(), limited())
  t.send('Build it')
  await until(() => t.chat().status === 'waiting')
  t.handle({ type: 'extension.wait.answer', chatId: t.chatId, extension: 'reconnect', button: 'now' })
  await until(() => t.prompts.length === 2)
  expect(t.prompts[1]).toContain(LIMIT_PROMPT)

  // The limit hadn't reset: it pauses again, and this time the user cancels.
  await until(() => t.chat().status === 'waiting' && t.pausedWait() !== undefined)
  t.handle({ type: 'extension.wait.answer', chatId: t.chatId, extension: 'reconnect', button: 'cancel' })
  await t.settled()
  expect(t.shown().at(-1)).toBe('Not resuming after the usage limit')
  expect(t.saved()).toEqual({})
  expect(t.notified).toEqual([])
})

it('a restart keeps the pause: the chat comes back paused and resumes at the reset', async () => {
  const clock = { now: START, reads: 0 }
  const first = await boot({ clock })
  first.plans.push(limited())
  first.send('Build it')
  await until(() => first.chat().status === 'waiting')
  await first.close()
  // Quitting let go of the hold in memory only: both files stay for the next start.
  expect(existsSync(first.heldFile())).toBe(true)
  expect(first.saved()[first.chatId]).toBeDefined()

  const t = await boot({ garage: first.garage, clock })
  expect(t.chatId).toBe(first.chatId)
  await until(() => t.chat().status === 'waiting' && t.pausedWait()?.text.startsWith('Paused for usage limit') === true)
  await t.looked()
  expect(t.prompts).toHaveLength(0)

  clock.now = Date.parse(RESET) + MARGIN
  await until(() => t.prompts.length === 1)
  await t.settled()
  expect(t.prompts[0]).toContain(LIMIT_PROMPT)
  expect(t.shown()).toEqual(['> Build it', 'Half done', 'Usage limit reset, continued', 'Done'])
  expect(existsSync(t.heldFile())).toBe(false)
})

it('a reset that passed while Kothar was closed resumes as soon as it starts', async () => {
  const clock = { now: START, reads: 0 }
  const first = await boot({ clock })
  first.plans.push(limited())
  first.send('Build it')
  await until(() => first.chat().status === 'waiting')
  await first.close()

  clock.now = Date.parse(RESET) + 5 * 60 * 60_000
  const t = await boot({ garage: first.garage, clock })
  await until(() => t.prompts.length === 1)
  await t.settled()
  expect(t.resumes()).toBe(1)
})

it('a Mac that slept past the reset resumes once when it wakes', async () => {
  const t = await boot()
  t.plans.push(limited())
  t.send('Build it')
  await until(() => t.chat().status === 'waiting')
  // Asleep for hours: the clock jumps far past the reset while the timer was stopped.
  t.clock.now = Date.parse(RESET) + 4 * 60 * 60_000
  await until(() => t.prompts.length === 2)
  await t.settled()
  await t.sentinel()
  t.clock.now += 60 * 60_000
  await t.looked()
  expect(t.resumes()).toBe(1)
  expect(t.shown().filter((line) => line === 'Usage limit reset, continued')).toHaveLength(1)
})

it('a subagent paused for the limit doesn’t report until it resumes, then its report reaches its lead once', async () => {
  const t = await boot()
  const host = t.host()
  const worker = host.createChat({ name: 'Helper', parentId: t.chatId })
  t.plans.push(limited())
  host.send(worker.id, 'Do the task')
  await until(() => t.chatOf(worker.id)?.status === 'waiting')
  await t.looked()
  expect(t.shown().filter((line) => line.startsWith('[report]'))).toEqual([])

  t.clock.now = Date.parse(RESET) + MARGIN
  await until(() => !t.chatOf(worker.id))
  await t.settled()
  expect(t.shown().filter((line) => line.startsWith('[report]'))).toEqual(['[report] Done'])
})

it('a subagent paused across a restart isn’t reported cut off, and reports once it resumes', async () => {
  const clock = { now: START, reads: 0 }
  const first = await boot({ clock })
  const worker = first.host().createChat({ name: 'Helper', parentId: first.chatId })
  first.plans.push(limited())
  first.host().send(worker.id, 'Do the task')
  await until(() => first.chatOf(worker.id)?.status === 'waiting')
  await first.close()

  const t = await boot({ garage: first.garage, clock })
  await until(() => t.chatOf(worker.id)?.status === 'waiting' && t.pausedWait(worker.id) !== undefined)
  await t.looked()
  // Its lead heard nothing: no "cut off" report woke it.
  expect(t.shown().filter((line) => line.startsWith('[report]'))).toEqual([])
  expect(t.chat().queue).toEqual([])

  clock.now = Date.parse(RESET) + MARGIN
  await until(() => !t.chatOf(worker.id))
  await t.settled()
  expect(t.shown().filter((line) => line.startsWith('[report]'))).toEqual(['[report] Done'])
})

it('a kept pause whose extension is gone at the next start ends: the subagent reports the limit', async () => {
  const clock = { now: START, reads: 0 }
  const first = await boot({ clock })
  const worker = first.host().createChat({ name: 'Helper', parentId: first.chatId })
  first.plans.push(limited())
  first.host().send(worker.id, 'Do the task')
  await until(() => first.chatOf(worker.id)?.status === 'waiting')
  await first.close()

  const t = await boot({ garage: first.garage, clock, withReconnect: false })
  await until(() => !t.chatOf(worker.id))
  await t.settled()
  expect(t.shown().filter((line) => line.startsWith('[report]'))).toEqual(['[report] Half done (The account’s 5-hour usage limit is reached)'])
})

it('an unknown reset time tries again on a doubling wait, capped, says so, and gives up after its tries', async () => {
  const t = await boot()
  for (let i = 0; i <= LIMIT_MAX_TRIES; i++) t.plans.push(limited(null))
  t.send('Build it')
  const waits: number[] = []
  for (let i = 0; i < LIMIT_MAX_TRIES; i++) {
    await until(() => t.chat().status === 'waiting' && t.saved()[t.chatId]?.tries === i)
    expect(t.pausedWait()!.text).toMatch(/^Paused for usage limit · reset time unknown, tries again at .+$/)
    const { at, known } = t.saved()[t.chatId]!
    expect(known).toBe(false)
    waits.push(at - t.clock.now)
    t.clock.now = at
    await until(() => t.prompts.length === i + 2)
  }
  expect(waits).toEqual([FIRST, 2 * FIRST, CAP, CAP, CAP, CAP, CAP, CAP])
  await t.settled()
  expect(t.shown().at(-1)).toBe(`Still at the usage limit after ${LIMIT_MAX_TRIES} tries, so Kothar stopped resuming. Send a message to try again.`)
  expect(t.notified).toEqual(['Paused for usage limit'])
  expect(t.saved()).toEqual({})
})

it('leaves the limit to an extension that takes the chat past it (Account switching)', async () => {
  // As Account switching does when another account is free: it sends the message again, at once.
  const switcher: Extension = {
    id: 'switcher',
    name: 'Switcher',
    description: '',
    enabledByDefault: true,
    onLimitReached: ({ chat }, { host }) => host.retry(chat.id),
  }
  const t = await boot({ more: [switcher] })
  t.plans.push(limited())
  t.send('Build it')
  await until(() => t.prompts.length === 2)
  await t.settled()
  expect(t.saved()).toEqual({})
  expect(existsSync(t.heldFile())).toBe(false)
  expect(t.resumes()).toBe(0)
  expect(t.prompts.some((p) => p.includes(CONTINUE_PROMPT))).toBe(false)
  expect(t.shown().at(-1)).toBe('Done')
})

describe('a pause another extension moves up (Account switching, when another account or engine resets first)', () => {
  const SOONER = Date.parse('2026-12-19T06:45:00Z')
  // Says each limited chat goes on at `at`, as Account switching does once it has nowhere to move it now.
  const mover = (at: number, said: (boolean | undefined)[] = []): Extension => ({
    id: 'mover',
    name: 'Mover',
    description: '',
    enabledByDefault: true,
    onLimitReached({ chat }, { host }) {
      // Not the sentinel's.
      if (chat.name === 'Space') said.push(host.use<LimitPause>(LIMIT_PAUSE)?.resumeBy(chat.id, at))
    },
  })
  const lineFor = (t: Awaited<ReturnType<typeof boot>>, at: number) => `Paused for usage limit · resumes ${t.host().time.reset(at, t.clock.now)}`
  const paused = (t: Awaited<ReturnType<typeof boot>>) => until(() => t.chat().status === 'waiting' && t.pausedWait() !== undefined)

  it('shows that time and goes on then, not at the last engine’s own reset', async () => {
    const said: (boolean | undefined)[] = []
    const t = await boot({ more: [mover(SOONER, said)] })
    t.plans.push(limited())
    t.send('Build it')
    await paused(t)
    expect(said).toEqual([true])
    expect(t.pausedWait()!.text).toBe(lineFor(t, SOONER))
    expect(t.pausedWait()!.text).not.toBe(lineFor(t, Date.parse(RESET) + MARGIN))
    expect(t.saved()[t.chatId]).toEqual({ at: SOONER, known: true, tries: 0 })

    // The extension that moved it has its moment to go first.
    t.clock.now = SOONER + HANDOVER - 1
    await t.looked()
    expect(t.prompts).toHaveLength(1)
    t.clock.now = SOONER + HANDOVER
    await until(() => t.prompts.length === 2)
    await t.settled()
    expect(t.prompts[1]).toContain(LIMIT_PROMPT)
    expect(t.saved()).toEqual({})
  })

  it('leaves it to that extension when it goes on first', async () => {
    const t = await boot({ more: [mover(SOONER)] })
    t.plans.push(limited())
    t.send('Build it')
    await paused(t)
    t.clock.now = SOONER
    t.host().continue(t.chatId, 'On another account')
    await until(() => t.prompts.length === 2)
    await t.settled()
    await t.sentinel()
    t.clock.now = Date.parse(RESET) + 2 * MARGIN
    await t.looked()
    expect(t.resumes()).toBe(0)
  })

  it('keeps that time after a restart, with the extension gone too', async () => {
    const clock = { now: START, reads: 0 }
    const first = await boot({ clock, more: [mover(SOONER)] })
    first.plans.push(limited())
    first.send('Build it')
    await paused(first)
    await first.close()
    const t = await boot({ garage: first.garage, clock })
    await until(() => t.pausedWait()?.text === lineFor(t, SOONER))
    clock.now = SOONER
    await until(() => t.prompts.length === 1)
    await t.settled()
    expect(t.resumes()).toBe(1)
  })

  it('Cancel ends it, and Resume now goes on at once and pauses for the same time again', async () => {
    const t = await boot({ more: [mover(SOONER)] })
    t.plans.push(limited(), limited())
    t.send('Build it')
    await paused(t)
    t.handle({ type: 'extension.wait.answer', chatId: t.chatId, extension: 'reconnect', button: 'now' })
    await until(() => t.prompts.length === 2 && t.pausedWait()?.text === lineFor(t, SOONER))
    t.handle({ type: 'extension.wait.answer', chatId: t.chatId, extension: 'reconnect', button: 'cancel' })
    await t.settled()
    expect(t.saved()).toEqual({})
    await t.sentinel()
    t.clock.now = SOONER + 2 * MARGIN
    await t.looked()
    expect(t.resumes()).toBe(1)
  })

  it('takes no later time, and none for a chat that isn’t paused', async () => {
    const said: (boolean | undefined)[] = []
    const t = await boot({ more: [mover(Date.parse(RESET) + 2 * MARGIN, said)] })
    expect(t.host().use<LimitPause>(LIMIT_PAUSE)!.resumeBy(t.chatId, SOONER)).toBe(false)
    t.plans.push(limited())
    t.send('Build it')
    await paused(t)
    expect(said).toEqual([false])
    expect(t.pausedWait()!.text).toBe(lineFor(t, Date.parse(RESET) + MARGIN))
  })
})
