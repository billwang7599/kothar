import { describe, expect, it } from 'vitest'
import type { ChatEntry, ChatState, CoreMessage } from '@kothar/core/shared'
import { inboxEntries } from './inbox.ts'
import { initialState, reduce } from './state.ts'
import { toolLabel } from './tool-labels.ts'

const at = '2026-11-29T12:00:00.000Z'
const questions = [
  { header: 'Database', question: 'Which database?', options: [{ label: 'Postgres', description: '' }, { label: 'SQLite', description: '' }], multiSelect: false },
]
const call = (toolId: string): ChatEntry => ({
  at,
  type: 'tool.started',
  toolId,
  name: 'mcp__kothar__ask_user',
  kind: 'mcp',
  summary: 'ask_user',
  input: { questions },
})

const opened = (entries: ChatEntry[], status: ChatState['status'] = 'waiting') =>
  reduce(initialState, {
    type: 'snapshot',
    chats: [
      { id: 'c1', name: 'Space', folders: [], files: [], engine: 'pi', archived: false, createdAt: at, status, entries, draft: '', queue: [] },
    ],
  } as unknown as CoreMessage).chats[0]!

describe("Kothar's ask_user in the chat", () => {
  it("takes the place of the agent's running ask_user row, as an engine's own question does", () => {
    const chat = opened([
      { at, type: 'user.message', text: 'Set up the database' },
      call('t1'),
      { at, type: 'question.asked', requestId: 'q-1', questions },
    ])
    expect(chat.items.map((i) => i.kind)).toEqual(['user', 'question'])
    expect(chat.items[1]).toMatchObject({ kind: 'question', requestId: 'q-1', outcome: 'pending', questions })
  })

  it('stands on its own when no ask_user call is running, such as an extension asking', () => {
    const chat = opened([
      { at, type: 'user.message', text: 'Release it' },
      call('t1'),
      { at, type: 'tool.completed', toolId: 't1', output: 'Questions: options: too small', isError: true },
      { at, type: 'question.asked', requestId: 'q-2', questions },
    ])
    expect(chat.items.map((i) => i.kind)).toEqual(['user', 'tool', 'question'])
  })

  it('is in the Inbox while it waits, and answered once the user picks', () => {
    const entries: ChatEntry[] = [call('t1'), { at, type: 'question.asked', requestId: 'q-1', questions }]
    expect(inboxEntries([opened(entries)]).map((e) => e.kind)).toEqual(['question'])
    const answered = opened([...entries, { at, type: 'question.resolved', requestId: 'q-1', answers: { 'Which database?': ['SQLite'] } }], 'running')
    expect(answered.items.at(-1)).toMatchObject({ outcome: 'answered', answers: { 'Which database?': ['SQLite'] } })
    expect(inboxEntries([answered])).toEqual([])
  })

  it('labels the row with the first question, on every engine’s naming', () => {
    const two = { questions: [...questions, { ...questions[0]!, question: 'Seed it?' }] }
    expect(toolLabel('mcp__kothar__ask_user', two)).toEqual({ label: 'Asked you', detail: 'Which database? (+1 more)' })
    expect(toolLabel('kothar_ask_user', { questions })).toEqual({ label: 'Asked you', detail: 'Which database?' })
    expect(toolLabel('kothar/ask_user', {})).toEqual({ label: 'Asked you' })
  })
})
