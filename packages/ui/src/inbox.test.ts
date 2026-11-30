import { expect, test } from 'vitest'
import { INBOX_TARGET, inboxAnnouncement, inboxEntries, inboxGroups, inboxLabel, lastLine, openTarget, waitedFor, whereFrom } from './inbox.ts'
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

test('a wait keeps the time it was first seen', () => {
  const plan = chat('plan2', { status: 'running', waits: [{ extension: 'plan', text: 'Approve the plan? (time)', buttons: [] }] })
  expect(inboxEntries([plan], NOW)[0]!.since).toBe(NOW)
  expect(inboxEntries([plan], NOW + 5 * 60_000)[0]!.since).toBe(NOW)
})

test('the count is in the accessible name', () => {
  expect(inboxLabel(0)).toBe('Inbox')
  expect(inboxLabel(2)).toBe('Inbox, 2 waiting')
})

test('the live region speaks only when the count rises', () => {
  expect(inboxAnnouncement(0, 1)).toBe('1 card needs you in the Inbox')
  expect(inboxAnnouncement(1, 3)).toBe('3 cards need you in the Inbox')
  expect(inboxAnnouncement(3, 2)).toBeUndefined()
  expect(inboxAnnouncement(2, 2)).toBeUndefined()
})

test('the context line is the reply’s last line, as plain text', () => {
  expect(lastLine(permissionIn('a', 'r', 1))).toBe('First this:')
  expect(lastLine(chat('b'))).toBeUndefined()
})

test('waiting times read in words', () => {
  expect(waitedFor(NOW - 20_000, NOW)).toBe('waiting under a minute')
  expect(waitedFor(NOW - 4 * 60_000, NOW)).toBe('waiting 4 min')
  expect(waitedFor(NOW - 130 * 60_000, NOW)).toBe('waiting 2 h')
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
