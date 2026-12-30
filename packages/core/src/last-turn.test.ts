import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { ANSWER_CHARS, ASKED_CHARS, lastTurnOf, markdownStart, startOf } from './last-turn.ts'
import { QUIT_MID_TURN, type ChatEntry, type CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

type Unstamped = ChatEntry extends infer E ? (E extends ChatEntry ? Omit<E, 'at'> : never) : never
const log = (...entries: Unstamped[]) => entries.map((e, i) => ({ at: new Date(i * 1000).toISOString(), ...e }) as ChatEntry)
const user = (text: string, more: object = {}): Unstamped => ({ type: 'user.message', text, ...more })
const said = (text: string): Unstamped => ({ type: 'text.completed', text })
const started: Unstamped = { type: 'turn.started' }
const ended = (error?: string): Unstamped => ({ type: 'turn.completed', ...(error && { error }) })
const report = (name: string, text: string, more: object = {}): Unstamped => ({ type: 'worker.report', chatId: name, name, text, ...more })

describe('what a finished turn was about', () => {
  it('is the user’s last words and the final reply, not what was said on the way', () => {
    const entries = log(user('Old'), started, said('Old answer'), ended(), user('Fix the header'), started, said('Looking.'), said('Fixed it.'), ended())
    expect(lastTurnOf(entries)).toEqual({ asked: 'Fix the header', answer: 'Fixed it.' })
  })

  it('is nothing before a turn has ended', () => {
    expect(lastTurnOf([])).toBeUndefined()
    expect(lastTurnOf(log(user('Hi'), started, said('Working')))).toBeUndefined()
  })

  it('says a failed turn failed, and never shows an older answer as its own', () => {
    const entries = log(user('One'), started, said('First answer'), ended(), user('Two'), started, ended('Out of credit'))
    expect(lastTurnOf(entries)).toEqual({ asked: 'Two', error: 'Out of credit' })
  })

  it('says a stopped turn was stopped, with what it had said', () => {
    expect(lastTurnOf(log(user('Go'), started, said('Half of it'), ended('Interrupted')))).toEqual({ asked: 'Go', answer: 'Half of it', stopped: true })
  })

  it('says a turn Kothar closed on was cut off', () => {
    expect(lastTurnOf(log(user('Go'), started, said('Half'), ended(QUIT_MID_TURN)))).toMatchObject({ answer: 'Half', error: 'Kothar closed before it finished.' })
  })

  it('keeps what the user asked through subagents’ reports, extensions’ messages and Kothar’s own prompts', () => {
    const entries = log(
      user('Test every page'), started, said('Started two subagents.'), ended(),
      report('Checker', 'All pass'), started, ended('Offline'),
      started, said('Back.'), ended(),
      user('p12 exited', { from: 'processes' }), started, said('Every page works.'), ended(),
    )
    expect(lastTurnOf(entries)).toEqual({ asked: 'Test every page', answer: 'Every page works.' })
  })

  it('names the space that asked, and never passes its words off as the user’s', () => {
    const asked = report('Storefront', 'Which port?', { space: { hops: 1 } })
    expect(lastTurnOf(log(user('Mine'), started, said('Ok'), ended(), asked, started, said('4318'), ended()))).toEqual({
      asked: 'Which port?',
      askedBy: 'Storefront',
      answer: '4318',
    })
    // The user's own words in the same turn come first, and another space's answer carries on what the user asked.
    expect(lastTurnOf(log(asked, user('And the host?', { midTurn: true }), said('localhost'), ended()))).toEqual({ asked: 'And the host?', answer: 'localhost' })
    const answer = report('Payments', '4318', { space: { hops: 1, reply: true } })
    expect(lastTurnOf(log(user('Ask Payments'), started, ended(), answer, started, said('It’s 4318.'), ended()))).toEqual({ asked: 'Ask Payments', answer: 'It’s 4318.' })
  })

  it('knows a message of files alone by their names, and skips one that was deleted', () => {
    const file = { name: 'shot.png', path: '/x/shot.png', mimeType: 'image/png', size: 1 }
    expect(lastTurnOf(log(user('', { attachments: [file] }), started, said('A cat'), ended()))?.asked).toBe('shot.png')
    expect(lastTurnOf(log({ type: 'entry.removed' }, started, { type: 'entry.removed' }, ended()))).toEqual({})
  })
})

describe('cutting text', () => {
  it('cuts between words, and marks the cut', () => {
    expect(startOf('  short  ', 10)).toBe('short')
    expect(startOf('one two three four', 12)).toBe('one two…')
    expect(startOf('one two three', 7)).toBe('one two…')
    const long = 'word '.repeat(1000)
    const turn = lastTurnOf(log(user(long), started, said(long), ended()))!
    expect(turn.asked!.length).toBeLessThanOrEqual(ASKED_CHARS + 1)
    expect(turn.answer!.length).toBeLessThanOrEqual(ANSWER_CHARS + 1)
    expect(turn.answer).toMatch(/word…$/)
  })

  it('cuts a text without spaces, but never through one character', () => {
    expect(startOf('😀'.repeat(10), 5)).toBe('😀😀…')
    expect(startOf('字'.repeat(10), 5)).toBe('字字字字字…')
  })

  it('closes a code block the cut falls in, and only then', () => {
    const code = '```ts\nconst a = 1\nconst b = 2\nconst c = 3\n```'
    expect(markdownStart(code, 100)).toBe(code)
    expect(markdownStart(code, 24)).toMatch(/…\n```$/)
    expect(markdownStart(`${code}\nand then some more words`, 55)).not.toMatch(/```$/)
  })
})

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  for (const core of cores.splice(0)) await core.close(true)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function open(script: () => FakeStep[], again?: string, delayMs = 0) {
  const garage = again ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-last-turn-')))
  if (!again) dirs.push(garage)
  const adapter = createFakeAdapter(script, delayMs)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, stopGraceMs: 30, extensions: [] })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (message: Parameters<typeof core.handle>[0]) => core.handle(message, () => {})
  if (!again) {
    handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true })
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
    handle({ type: 'chat.create', name: 'Web' })
  }
  const space = () => core.chats().find((c) => c.name === 'Web')!
  const send = async (text: string) => {
    const before = space().doneAt
    handle({ type: 'chat.send', chatId: space().id, text })
    await until(() => space().status === 'idle' && space().doneAt !== before)
  }
  return { core, garage, messages, handle, space, send }
}

describe('a space’s unseen turn, as the window hears of it', () => {
  it('comes with the chat, survives a restart without being saved, and goes once it’s seen', async () => {
    const t = open(() => [{ type: 'text.completed', text: 'All done.' }])
    await t.send('Tidy up')
    expect(t.messages.findLast((m) => m.type === 'chat.updated')).toMatchObject({ chat: { lastTurn: { asked: 'Tidy up', answer: 'All done.' } } })
    await t.core.close(true)
    // Nothing new in the chat's file, so an older Kothar reads it as before.
    expect(readFileSync(join(t.garage, 'chats', t.space().id, 'chat.json'), 'utf8')).not.toContain('lastTurn')

    const again = open(() => [], t.garage)
    expect(again.space().lastTurn).toEqual({ asked: 'Tidy up', answer: 'All done.' })
    again.handle({ type: 'chat.read', chatId: again.space().id })
    expect(again.space().lastTurn).toBeUndefined()
  })

  it('says so when it failed, and when it was stopped', async () => {
    const failing = open(() => [{ type: 'turn.completed', error: 'Out of credit' }])
    await failing.send('Try')
    expect(failing.space().lastTurn).toEqual({ asked: 'Try', error: 'Out of credit' })

    const slow = open(() => [{ type: 'text.delta', text: 'Working' }, { type: 'text.completed', text: 'Working on it' }], undefined, 60_000)
    slow.handle({ type: 'chat.send', chatId: slow.space().id, text: 'Long one' })
    await until(() => slow.space().status === 'running')
    slow.handle({ type: 'chat.interrupt', chatId: slow.space().id })
    await until(() => slow.space().doneAt !== undefined)
    expect(slow.space().lastTurn).toMatchObject({ asked: 'Long one', stopped: true })
  })

  it('has none for a turn Kothar was closed on, which isn’t unread', async () => {
    const t = open(() => [{ type: 'text.completed', text: 'Never said' }], undefined, 60_000)
    t.handle({ type: 'chat.send', chatId: t.space().id, text: 'Go' })
    await until(() => t.space().status === 'running')
    await t.core.close(true)
    expect(open(() => [], t.garage).space().lastTurn).toBeUndefined()
  })

  it('reads a chat from before, unseen when Kothar was updated', () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-last-turn-')))
    dirs.push(garage)
    const dir = join(garage, 'chats', 'old')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: 'old', name: 'Web', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', doneAt: '2026-01-02T00:00:00.000Z' }))
    writeFileSync(join(dir, 'log.jsonl'), log(user('Before'), started, said('Yes.'), ended()).map((e) => JSON.stringify(e) + '\n').join(''))
    expect(open(() => [], garage).space().lastTurn).toEqual({ asked: 'Before', answer: 'Yes.' })
  })

  it('no longer holds a message once it’s deleted', async () => {
    const t = open(() => [{ type: 'text.completed', text: 'The code is 1234.' }])
    await t.send('What’s the code?')
    const entry = t.space().entries.findIndex((e) => e.type === 'text.completed')
    t.handle({ type: 'chat.deleteMessage', chatId: t.space().id, entry })
    await until(() => !JSON.stringify(t.messages.findLast((m) => m.type === 'chat.updated')).includes('1234'))
    expect(t.space().lastTurn?.answer).toBeUndefined()
  })
})
