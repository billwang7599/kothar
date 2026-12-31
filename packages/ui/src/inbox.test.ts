import { expect, test } from 'vitest'
import { INBOX_TARGET, inboxAnnouncement, inboxEntries, inboxLabel, inboxReplies, repliesAnnouncement } from './inbox.ts'
import { answeredWords, inboxGroups, lastLine, openTarget, replyWords, waitedFor, whereFrom } from './inbox-cards.ts'
import { merged } from './notifications.ts'
import type { ChatView, Permission } from './state.ts'

const NOW = Date.parse('2026-11-28T12:00:00.000Z')
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()

const chat = (id: string, over: Partial<ChatView> = {}): ChatView => ({
  id,
  name: id,
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
  ...over,
})

const ask = (requestId: string, outcome: Permission['outcome'] = 'pending'): Permission => ({
  requestId,
  name: 'Bash',
  toolKind: 'shell',
  summary: 'ls -la',
  input: { command: 'ls -la' },
  outcome,
})

const permissionIn = (id: string, requestId: string, minutesAgo: number, over: Partial<ChatView> = {}) =>
  chat(id, {
    status: 'waiting',
    items: [{ kind: 'text', text: 'I’ll list the files.\n\nFirst **this**:' }, { kind: 'permission', ...ask(requestId) }],
    entries: [{ type: 'permission.requested', at: at(minutesAgo), requestId, name: 'Bash', kind: 'shell', summary: 'ls -la', input: {} } as never],
    ...over,
  })

const questionIn = (id: string, requestId: string, minutesAgo: number, outcome: 'pending' | 'answered' = 'pending') =>
  chat(id, {
    status: 'waiting',
    items: [{ kind: 'question', requestId, outcome, questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [] }] }],
    entries: [{ type: 'question.asked', at: at(minutesAgo), requestId, questions: [] } as never],
  })

test('every space, Home and workers are listed, grouped by space and oldest first', () => {
  const home = permissionIn('main', 'h1', 2, { name: 'Home', extension: 'home' })
  const pay = permissionIn('pay', 'p1', 9, { name: 'Payments' })
  const worker = permissionIn('w1', 'w1r', 12, { name: 'tests', parentId: 'pay', worker: true })
  const site = questionIn('site', 'q1', 5)
  const entries = inboxEntries([home, pay, worker, site], NOW)
  expect(entries.map((e) => e.key.split('\u0000')[1])).toEqual(['w1r', 'p1', 'q1', 'h1'])
  const groups = inboxGroups(entries)
  expect(groups.map((g) => g.space.name)).toEqual(['Payments', 'site', 'Home'])
  expect(groups[0]!.entries.map(whereFrom)).toEqual(['Payments › tests', 'Payments'])
})

test('questions and extension waits are in it; answered cards, idle chats and archived spaces are not', () => {
  const answered = chat('done', { status: 'running', items: [{ kind: 'permission', ...ask('d1', 'allowed') }] })
  const asked = questionIn('q', 'q1', 3)
  const answeredQuestion = questionIn('qa', 'q2', 3, 'answered')
  const ended = chat('ended', { status: 'idle', items: [{ kind: 'permission', ...ask('e1') }] })
  const plan = chat('plan', { status: 'running', waits: [{ extension: 'plan', text: 'Approve the plan?', buttons: [] }] })
  const archived = permissionIn('old', 'o1', 1, { archived: true })
  const underArchived = permissionIn('oldw', 'o2', 1, { parentId: 'old', worker: true })
  const entries = inboxEntries([answered, asked, answeredQuestion, ended, plan, archived, underArchived], NOW)
  expect(entries.map((e) => [e.chat.id, e.kind])).toEqual([
    ['q', 'question'],
    ['plan', 'wait'],
  ])
})

test('a tool row’s own pending permission counts, as in the chat', () => {
  const tool = chat('t', {
    status: 'waiting',
    items: [{ kind: 'tool', toolId: 'x', name: 'Bash', summary: 'rm', state: 'waiting', output: '', permission: ask('t1') }],
  })
  expect(inboxEntries([tool], NOW).map((e) => e.kind)).toEqual(['permission'])
})

test('a wait seen after a reload dates from its chat’s latest step', () => {
  const plan = chat('plan3', {
    status: 'running',
    waits: [{ extension: 'plan', text: 'Approve the plan? (reload)', buttons: [] }],
    entries: [{ type: 'user.message', at: at(7), text: 'Plan it' } as never],
  })
  expect(inboxEntries([plan], NOW)[0]!.since).toBe(NOW - 7 * 60_000)
})

test('a card whose engine used its id before counts from its own request, and folds with its own answer', () => {
  const asked = (minutesAgo: number) => permissionIn('a', 'codex-0', minutesAgo)
  const waiting = { ...asked(3), items: [{ kind: 'permission' as const, ...ask('codex-0', 'denied') }, ...asked(3).items], entries: [...asked(600).entries!, ...asked(3).entries!] }
  const entry = inboxEntries([waiting], NOW)[0]!
  expect(entry.since).toBe(NOW - 3 * 60_000)
  const settled = { ...waiting, items: waiting.items.with(-1, { kind: 'permission', ...ask('codex-0', 'allowed') }) }
  expect(answeredWords(entry, [settled])).toBe('Approved')
})

test('a card that went says Approved or Answered only for that outcome', () => {
  const words = (space: ChatView, item: object, status: ChatView['status'] = 'running') => answeredWords(inboxEntries([space], NOW)[0]!, [{ ...space, status, items: [item as never] }])
  const approval = permissionIn('pay', 'p1', 1)
  const said = (outcome: Permission['outcome'], status?: ChatView['status']) => words(approval, { kind: 'permission', ...ask('p1', outcome) }, status)
  expect([said('allowed'), said('denied'), said('cancelled')]).toEqual(['Approved', 'Denied', 'Cancelled'])
  // Stop, on a card still waiting: the row goes before the core has said how it ended.
  expect([said('pending', 'stopping'), said('pending', 'idle')]).toEqual(['Cancelled', 'Cancelled'])
  expect(said('pending')).toBeUndefined()
  const question = questionIn('site', 'q1', 1)
  const told = (outcome: string, status?: ChatView['status']) => words(question, { ...question.items[0], outcome }, status)
  expect([told('answered'), told('skipped'), told('cancelled')]).toEqual(['Answered', 'Skipped', 'Cancelled'])
  expect([told('pending', 'stopping'), told('pending')]).toEqual(['Cancelled', undefined])
  // Not known at all: its messages, or its whole space, are gone.
  for (const space of [approval, question]) {
    expect(answeredWords(inboxEntries([space], NOW)[0]!, [{ ...space, items: [] }])).toBeUndefined()
    expect(answeredWords(inboxEntries([space], NOW)[0]!, [])).toBeUndefined()
  }
  // A wait has no outcome: Answered is only for a button pressed here.
  const plan = chat('plan3', { status: 'waiting', waits: [{ extension: 'plan', text: 'Plan ready', buttons: [] }] })
  const wait = inboxEntries([plan], NOW)[0]!
  expect(answeredWords(wait, [{ ...plan, status: 'running', waits: [] }], true)).toBe('Answered')
  expect(answeredWords(wait, [{ ...plan, status: 'running', waits: [] }])).toBeUndefined()
  expect(answeredWords(wait, [{ ...plan, status: 'stopping', waits: [] }], true)).toBeUndefined()
})

test('a wait keeps the time it was first seen', () => {
  const plan = chat('plan2', { status: 'running', waits: [{ extension: 'plan', text: 'Approve the plan? (time)', buttons: [] }] })
  expect(inboxEntries([plan], NOW)[0]!.since).toBe(NOW)
  expect(inboxEntries([plan], NOW + 5 * 60_000)[0]!.since).toBe(NOW)
})

test('the count is in the accessible name', () => {
  expect(inboxLabel(0)).toBe('Home')
  expect(inboxLabel(2)).toBe('Home, 2 waiting')
  expect(inboxLabel(0, false, 1)).toBe('Home, 1 new reply')
  expect(inboxLabel(2, true, 3)).toBe('Home, 2 waiting, 3 new replies, an extension needs a download')
})

test('the live region speaks only when the count rises', () => {
  expect(inboxAnnouncement(0, 1)).toBe('1 thing needs you on Home')
  expect(inboxAnnouncement(1, 3)).toBe('3 things need you on Home')
  expect(inboxAnnouncement(3, 2)).toBeUndefined()
  expect(inboxAnnouncement(2, 2)).toBeUndefined()
  expect(repliesAnnouncement(0, 1)).toBe('1 new reply on Home')
  expect(repliesAnnouncement(2, 1)).toBeUndefined()
})

test('the context line is the reply’s last line, as plain text', () => {
  expect(lastLine(permissionIn('a', 'r', 1))).toBe('First this:')
  expect(lastLine(chat('b'))).toBeUndefined()
})

test('waiting times read in words', () => {
  expect(waitedFor(NOW - 20_000, NOW)).toBe('waiting under a minute')
  expect(waitedFor(NOW - 4 * 60_000, NOW)).toBe('waiting 4m')
  expect(waitedFor(NOW - 130 * 60_000, NOW)).toBe('waiting 2h')
})

test('Open goes where the card shows: a worker’s permission in its space, its question in its own view', () => {
  const pay = chat('pay')
  const worker = permissionIn('w', 'r', 1, { parentId: 'pay', worker: true })
  const [entry] = inboxEntries([pay, worker], NOW)
  expect(openTarget(entry!).id).toBe('pay')
  const q = { ...questionIn('wq', 'q', 1), parentId: 'pay', worker: true }
  expect(openTarget(inboxEntries([pay, q], NOW)[0]!).id).toBe('wq')
})

test('a merged notification of cards that need the user opens the Inbox; one notice still opens its chat', () => {
  const need = (chatId: string) => ({ kind: 'needsYou' as const, chatId, open: chatId, title: chatId, body: '' })
  expect(merged([need('a'), need('b'), need('c')])).toMatchObject({ title: '3 need you', open: INBOX_TARGET })
  expect(merged([need('a')]).open).toBe('a')
  expect(merged([need('a'), { kind: 'errors', chatId: 'b', open: 'b', title: 'b', body: '' }]).open).toBe('a')
})

const finished = (id: string, minutesAgo: number, over: Partial<ChatView> = {}) => chat(id, { doneAt: at(minutesAgo), lastTurn: { answer: 'Done.' }, ...over })
const replied = (chats: ChatView[], watched?: string, kept?: string, writes?: boolean) => inboxReplies(chats, watched, kept, writes).map((c) => c.id)

test('replies are the spaces that finished unseen, Home too, once each and newest first', () => {
  const seen = finished('seen', 1, { readAt: at(0) })
  expect(replied([finished('old', 9), finished('main', 5, { extension: 'home' }), finished('new', 2), seen, chat('never')])).toEqual(['new', 'main', 'old'])
})

test('no reply for a subagent, an archived space, the chat being looked at, or a space still going', () => {
  const lead = finished('lead', 3)
  const sub = (over: Partial<ChatView>) => finished('sub', 1, { worker: true, parentId: 'mid', ...over })
  const mid = chat('mid', { worker: true, parentId: 'lead' })
  expect(replied([finished('gone', 1, { archived: true }), finished('open', 1)], 'open')).toEqual([])
  expect(replied([finished('a', 1, { status: 'running' }), finished('b', 1, { status: 'waiting' }), finished('c', 1, { queue: [{ id: 'q', text: 'next' }] })])).toEqual([])
  // Its subagent's subagent runs, or waits for its turn to start: the space hears back from it, so it isn't done.
  expect(replied([lead, mid, sub({ status: 'running' })])).toEqual([])
  expect(replied([lead, mid, sub({ queue: [{ id: 'q', text: 'task' }] })])).toEqual([])
  // One that reports to nobody, or was cut off and stays, holds nothing up.
  expect(replied([lead, mid, sub({ status: 'running', quiet: true })])).toEqual(['lead'])
  expect(replied([lead, mid, sub({})])).toEqual(['lead'])
})

// doneAt is set however a turn ends, so on its own it says nothing about there being a reply.
test.each<[string, Partial<ChatView>, ChatView[], boolean]>([
  ['a normal turn', { lastTurn: { asked: 'x', answer: 'Done.' } }, [], true],
  ['a failed turn, which says it failed', { lastTurn: { asked: 'x', error: 'Out of credit' } }, [], true],
  ['a Stop', { lastTurn: { asked: 'x', answer: 'I was about to', stopped: true } }, [], false],
  ['a usage-limit pause', { status: 'waiting', waits: [{ extension: 'reconnect', text: 'Usage limit', buttons: [] }] }, [], false],
  ['a turn whose subagent still runs', {}, [chat('sub', { worker: true, parentId: 'a', status: 'running' })], false],
  ['a turn whose queue is carrying on', { status: 'running' }, [], false],
  ['a plan waiting for approval, which is a card above', { waits: [{ extension: 'plan', text: 'Plan ready', buttons: [] }] }, [], false],
])('a reply after %s', (_name, over, others, listed) => {
  expect(replied([finished('a', 1, over), ...others])).toEqual(listed ? ['a'] : [])
})

test('the reply whose row is open stays when its space starts again, until it’s seen', () => {
  const again = finished('a', 1, { status: 'running' })
  expect(replied([again], undefined, 'a')).toEqual(['a'])
  expect(replied([{ ...again, readAt: at(0) }], undefined, 'a')).toEqual([])
})

test('the reply being answered stays though it was read elsewhere, and no other does', () => {
  const read = ['a', 'b'].map((id) => finished(id, 1, { readAt: at(0) }))
  expect(replied(read, undefined, 'a', true)).toEqual(['a'])
  expect(replied(read, undefined, undefined, true)).toEqual([])
  expect(replied([chat('a')], undefined, 'a', true)).toEqual([])
})

test('a reply’s one line is its words, without Markdown’s marks, code fences or table rules', () => {
  expect(replyWords('## Done\n\n- Fixed **the header**\n1. See [the page](https://x.y)\n\n---\n\n```ts\nconst my_name = 1\n```')).toBe(
    'Done Fixed the header See the page const my_name = 1',
  )
  expect(replyWords('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('a   b 1   2')
})
