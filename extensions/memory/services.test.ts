// What Memory's services promise each other and the user's files, through the extension as Kothar runs it: each model
// call gets its own instructions (the user's edit of them where there is one), and Learned's old files move the first
// time Learned is read, never at start. A stub host and a scripted model; no real model is called.
import type { ChatSummary, CompletionRequest, ExtensionContext, ExtensionStorage, ExtensionValues, MemoryMessage } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { fullOf, setOwnFull } from './full-messages.ts'
import { until } from '@kothar/core/test-wait'
import { createMemoryExtension } from './index.ts'
import { changeState, dismiss, queueMerge, readState } from './learned.ts'
import { migrateLearned } from './learned-migrate.ts'
import { STATE_DAMAGED } from './learned-service.ts'
import { keepTidy, TIDY_BACKUP_FILE } from './learned-tidy.ts'
import { TAB_ID } from './panel.ts'
import { openSummaries, summaryFileOf } from './tree.ts'
import { UPGRADE_BACKUP_FILE } from './upgrade.ts'

const at = (id: number) => new Date(Date.UTC(2026, 11, 25) + id * 60_000).toISOString()
const said = (count: number, chars = 40): MemoryMessage[] =>
  Array.from({ length: count }, (_, id) => ({ id, at: at(id), kind: id % 2 ? 'talk' : 'user', text: `message ${id} `.padEnd(chars, '.') }))

const open: ReturnType<typeof createMemoryExtension>[] = []
afterEach(() => {
  for (const memory of open.splice(0)) void memory.onStop?.({} as ExtensionContext)
})

function setup(options: { files?: Record<string, string>; values?: ExtensionValues; prompts?: Record<string, string>; messages?: MemoryMessage[]; global?: string } = {}) {
  const files = new Map(Object.entries(options.files ?? {}))
  const unreadable = new Set<string>()
  const notes: string[] = []
  const calls: CompletionRequest[] = []
  const prompts: Record<string, string> = { ...options.prompts }
  const messages = options.messages ?? said(2)
  const chat = { id: 'c1', name: 'App' } as ChatSummary
  const storage: ExtensionStorage = {
    dir: '/nowhere/c1',
    read(name) {
      if (unreadable.has(name)) throw new Error(`EACCES: permission denied, open '${name}'`)
      return files.get(name)
    },
    write: (name, text) => void files.set(name, text),
    append: (name, text) => void files.set(name, (files.get(name) ?? '') + text),
    remove: (name) => void files.delete(name),
    list: () => [...files].map(([name, text]) => ({ name, size: text.length })),
  }
  const memory = createMemoryExtension({ debounceMs: 0, minChars: 1, learnedDebounceMs: 0, learnedMergeDebounceMs: 0 })
  open.push(memory)
  const host = {
    chats: () => [chat],
    chat: (id: string) => (id === chat.id ? chat : undefined),
    messages: () => messages,
    read: () => [{ at: at(0) }],
    chatStorage: () => storage,
    storage: { ...storage, dir: '/nowhere', read: () => undefined },
    now: () => new Date(at(100)),
    error() {},
    note: (_chatId: string, text: string) => void notes.push(text),
    refresh() {},
    globalInstructions: () => options.global ?? '',
    // As the core does: the user's edit, else the default the extension declared.
    prompt: (id: string) => prompts[id] ?? memory.prompts!.find((prompt) => prompt.id === id)!.text,
    async complete(request: CompletionRequest) {
      // A summary folded over and over fails its test instead of never ending.
      if (calls.length >= 50) throw new Error('too many calls')
      calls.push(request)
      const keys = [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => key)
      if (keys.length) return JSON.stringify({ summaries: keys.map((key) => ({ key, text: `summary of ${key}` })) })
      if (request.prompt.includes('<new>')) return JSON.stringify({ topic: 'Style', same: [] })
      if (request.prompt.includes('<current>')) return JSON.stringify({ lines: [] })
      return 'folded'
    },
  }
  const context = { host, values: options.values ?? {} } as unknown as ExtensionContext
  void memory.onStart!(context)
  const learn = (text: string, topic?: string) => memory.tools!.find((tool) => tool.name === 'learn')!.run({ text, topic }, { caller: chat, host } as never)
  const turn = () => memory.onTurnCompleted!({ chat } as never, context)
  const injected = () => memory.contextInstructions!({ chat } as never, context) as { text: string }[] | undefined
  const forget = (line: string) => memory.tools!.find((tool) => tool.name === 'forget_learned')!.run({ line }, { caller: chat, host } as never)
  const messagesRemoved = (firstMessage: number) => memory.onMessagesRemoved!({ chat, firstMessage } as never, context)
  // The damaged files kept aside, by the name they had.
  const aside = (name: string) => [...files].filter(([file]) => file.startsWith(`${name}.damaged-`)).map(([, text]) => text)
  return { memory, files, storage, unreadable, notes, calls, prompts, context, host, chat, learn, forget, turn, injected, messagesRemoved, aside }
}

const RULE = 'Only rules about git.'
const textOf = (memory: ReturnType<typeof createMemoryExtension>, id: string) => memory.prompts!.find((prompt) => prompt.id === id)!.text

describe('the instructions each model call gets', () => {
  const NOTICE = { learnedNotice: true, noticeRules: true, noticeCorrections: true, noticeFacts: true }

  it("the notice pass gets the user's own rule in place of ours, and the kinds ticked, and nothing else changes", async () => {
    const ours = setup({ values: NOTICE })
    void ours.turn()
    await ours.memory.whenLearned()
    const theirs = setup({ values: NOTICE, prompts: { 'learned-notice': RULE } })
    void theirs.turn()
    await theirs.memory.whenLearned()
    const rule = textOf(ours.memory, 'learned-notice')
    expect(ours.calls).toHaveLength(1)
    expect(ours.calls[0]!.system.split(rule)).toHaveLength(2)
    expect(theirs.calls).toEqual([{ ...ours.calls[0]!, system: ours.calls[0]!.system.replace(rule, () => RULE) }])

    const some = setup({ values: { ...NOTICE, noticeFacts: false }, prompts: { 'learned-notice': RULE } })
    void some.turn()
    await some.memory.whenLearned()
    expect(some.calls[0]!.system).toContain(`${RULE}\n\nAdd only these kinds of line: standing rules and preferences`)
  })

  it('reads the rule at each call, so an edit is used from the next turn', async () => {
    const messages = said(2)
    const t = setup({ values: NOTICE, messages })
    void t.turn()
    await t.memory.whenLearned()
    t.prompts['learned-notice'] = RULE
    messages.push({ id: 2, at: at(2), kind: 'user', text: 'Never merge' })
    void t.turn()
    await t.memory.whenLearned()
    expect(t.calls.map((call) => call.system.includes(RULE))).toEqual([false, true])
  })

  it("the notice pass's rule never reaches the check of a learned rule or the summaries", async () => {
    const t = setup({ values: NOTICE, prompts: { 'learned-notice': RULE, 'summarizer-tree': 'Sum up.' }, messages: said(2, 2_000) })
    await t.memory.whenIdle()
    expect(t.calls.map((call) => call.system)).toEqual(['Sum up.'])
    t.calls.length = 0
    void t.learn('Use tabs')
    await t.memory.whenLearned()
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0]!.prompt).toContain('<new>Use tabs</new>')
    expect(t.calls[0]!.system).toMatch(/^An AI coding agent keeps a list of standing rules/)
    expect(t.calls[0]!.system).not.toContain(RULE)
  })

  it("the rolling summary gets the user's edit of its own instructions", async () => {
    const t = setup({ values: { mode: 'rolling' }, prompts: { 'summarizer-rolling': 'Fold it.', 'summarizer-tree': 'Sum up.' }, messages: said(20, 4_000) })
    await t.memory.whenIdle()
    expect(t.calls.map((call) => call.system)).toEqual(['Fold it.'])
  })
})

describe("Learned's files from before", () => {
  const OLD = {
    'pinned.md': '- Never merge PRs (from 0)\n- Look here (you pinned 1)\n',
    'pinned.json': JSON.stringify({ cursor: 2, dismissed: ['Use spaces'], on: true }),
    'learned.md': '- Use tabs (from 1)\n',
    'AGENTS.md': '# App\n- Ship on Fridays\n',
  }
  const NOW = {
    'learned-items.md': '- Never merge PRs (from 0)\n- Use tabs (from 1)\n- Ship on Fridays\n',
    'learned-items.json': JSON.stringify({ cursor: 2, dismissed: ['Use spaces'], on: true }, null, 2) + '\n',
    'pinned.md': '- Look here (you pinned 1)\n',
    'pinned.json': JSON.stringify({ on: true }, null, 2) + '\n',
    'AGENTS.migrated.md': OLD['AGENTS.md'],
  }

  it('stay as they are when Kothar starts, and move at the first read, before the session gets them', () => {
    const t = setup({ files: OLD })
    expect(Object.fromEntries(t.files)).toEqual(OLD)
    expect(t.injected()![0]!.text).toContain('- Never merge PRs (from 0)\n- Use tabs (from 1)\n- Ship on Fridays')
    expect(Object.fromEntries(t.files)).toEqual(NOW)
  })

  it('move once: a file put back later waits for the next start', () => {
    const t = setup({ files: OLD })
    t.injected()
    t.files.set('AGENTS.md', 'Later\n')
    t.injected()
    expect(t.files.get('AGENTS.md')).toBe('Later\n')
  })

  it('move before the learn tool writes, so nothing is written over', async () => {
    const t = setup({ files: OLD })
    void t.learn('Squash on merge')
    await t.memory.whenLearned()
    expect(t.files.get('learned-items.md')).toBe(
      '## Style\n- Squash on merge (from 0)\n\n## General\n- Never merge PRs (from 0)\n- Use tabs (from 1)\n- Ship on Fridays\n',
    )
  })
})

describe('a damaged or unreadable file is never written over', () => {
  const CUT = '{\n  "cursor": 2,\n  "dismissed": ["Use tabs"], "merg'
  const STATE = JSON.stringify({ cursor: 2, dismissed: ['Use tabs'], merging: ['Ship on Fridays'] })

  it('a damaged learned-items.json is kept aside, and the user is told once', async () => {
    const t = setup({ files: { 'learned-items.json': CUT } })
    t.injected()
    void t.learn('Squash on merge')
    await t.memory.whenLearned()
    expect(t.aside('learned-items.json')).toEqual([CUT])
    expect(JSON.parse(t.files.get('learned-items.json')!)).toEqual({})
    t.injected()
    expect(t.notes).toEqual([STATE_DAMAGED])
  })

  it('one damaged while Kothar runs is kept aside too, never over an earlier one', () => {
    const t = setup({ files: { 'learned-items.json': CUT } })
    dismiss(t.storage, 'Use tabs')
    t.files.set('learned-items.json', 'worse')
    queueMerge(t.storage, 'Squash on merge')
    expect(t.aside('learned-items.json')).toEqual([CUT, 'worse'])
    expect(readState(t.storage)).toEqual({ merging: ['Squash on merge'] })
  })

  it('a missing file is made with no word', () => {
    const t = setup()
    t.injected()
    changeState(t.storage, (state) => ({ ...state, on: true }))
    expect(t.notes).toEqual([])
    expect([...t.files.keys()]).toEqual(['learned-items.json'])
  })

  it('while learned-items.json can’t be read, nothing changes it and nothing is learned', () => {
    const t = setup({ files: { 'learned-items.json': STATE } })
    t.unreadable.add('learned-items.json')
    expect(() => dismiss(t.storage, 'Use spaces')).toThrow('just now')
    expect(() => t.learn('Use tabs')).toThrow('just now')
    expect(t.files.get('learned-items.md')).toBeUndefined()
    expect(t.files.get('learned-items.json')).toBe(STATE)
    expect(t.notes).toEqual([])
  })

  it('while it can’t be read, the check for rules waits, and brings back none the user removed', async () => {
    const t = setup({ files: { 'learned-items.json': STATE }, values: { learnedNotice: true }, messages: said(6) })
    t.unreadable.add('learned-items.json')
    t.turn()
    await t.memory.whenLearned()
    expect(t.calls.filter((call) => call.prompt.includes('<current>'))).toEqual([])
    expect(t.files.get('learned-items.json')).toBe(STATE)
  })

  it('deleting messages still drops the summaries that quote them', () => {
    const t = setup({ files: { 'learned-items.json': STATE, 'summaries.jsonl': `${JSON.stringify({ id: 0, n: 1, text: 'quote', at: at(0) })}\n` } })
    t.unreadable.add('learned-items.json')
    expect(() => t.messagesRemoved(0)).toThrow('just now')
    expect(t.files.get('summaries.jsonl')).toBe('')
  })

  it('Messages in full: a damaged number is kept aside, an unreadable one left alone', () => {
    const t = setup({ files: { 'full.json': '{"full":' } })
    const own = () => fullOf(t.host as never, {}, t.chat)
    expect(own().from).toBe('default')
    setOwnFull(t.host as never, 'c1', 8)
    expect(t.aside('full.json')).toEqual(['{"full":'])
    expect(own()).toEqual({ value: 8, from: 'own' })
    t.unreadable.add('full.json')
    expect(own().from).toBe('default')
    expect(() => setOwnFull(t.host as never, 'c1', 20)).toThrow('just now')
    expect(() => setOwnFull(t.host as never, 'c1', undefined)).toThrow('just now')
    expect(t.files.get('full.json')).toBe('{"full":8}\n')
  })

  it('a damaged learned.json from before is kept when the rest moves', () => {
    const t = setup({ files: { 'learned.md': '- Use tabs (from 1)\n', 'learned.json': CUT } })
    expect(migrateLearned(t.storage)).toBe(true)
    expect(t.files.get('learned-items.md')).toBe('- Use tabs (from 1)\n')
    expect(t.aside('learned.json')).toEqual([CUT])
    expect(migrateLearned(t.storage)).toBe(false)
  })

  it('a rolling summary that can’t be read is not folded again from the start', async () => {
    const messages = said(20, 2_000)
    const saved = JSON.stringify({ upTo: 10, at: at(9), text: 'the summary so far' })
    const t = setup({ files: { 'rolling.json': saved }, values: { mode: 'rolling' }, messages })
    await t.memory.whenIdle()
    messages.push(...said(120, 2_000).slice(20))
    t.unreadable.add('rolling.json')
    void t.memory.onSessionEnded!({ chat: t.chat } as never, t.context)
    await t.memory.whenIdle()
    expect(t.calls).toEqual([])
    expect(t.files.get('rolling.json')).toBe(saved)
    // Readable again: the next message builds on it.
    t.unreadable.clear()
    void t.memory.onSessionEnded!({ chat: t.chat } as never, t.context)
    await t.memory.whenIdle()
    expect(t.calls[0]!.prompt).toContain('the summary so far')
  })

  it('a summary written after a line cut short is still there after a restart', () => {
    const t = setup({ files: { 'summaries.jsonl': '{"id":0,"n":1,"te' } })
    openSummaries(summaryFileOf(t.storage)).add([{ id: 1, n: 1, text: 'kept', at: at(1) }])
    expect([...openSummaries(summaryFileOf(t.storage)).all()].map((s) => s.text)).toEqual(['kept'])
  })
})

describe('a Tidy preview still open when a rule goes', () => {
  const RULES = '## PRs\n- Stack PRs (from 0)\n- The launch code is tulip (from 2)\n\n## Style\n- Use tabs (from 1)\n- Be brief (from 0)\n'
  // Tidy merged the first two into one rule and reworded the third.
  const PREVIEW = JSON.stringify({
    before: RULES,
    after: '## PRs\n- Stack PRs; the launch code is tulip (from 0, 2)\n\n## Style\n- Indent with tabs (from 1)\n- Be brief (from 0)\n',
    failed: 0,
    at: at(5),
  })
  const files = { 'learned-items.md': RULES, 'learned-tidy.json': PREVIEW }
  const everywhere = (t: ReturnType<typeof setup>) => [...t.files.values()].join('\n')

  it('deleting the message a rule came from takes the preview with it, so Keep can’t bring the rule back', () => {
    const t = setup({ files, messages: said(4) })
    t.messagesRemoved(2)
    keepTidy(t.storage)
    expect(everywhere(t)).not.toContain('tulip')
    expect(t.files.get('learned-items.md')).toContain('- Stack PRs (from 0)')
  })

  it('deleting a later message leaves the preview open', () => {
    const t = setup({ files, messages: said(4) })
    t.messagesRemoved(3)
    expect(t.files.get('learned-tidy.json')).toBe(PREVIEW)
  })

  it('a rule the agent forgot stays out of the rule it was merged into, and the others stay', () => {
    const t = setup({ files, messages: said(4) })
    void t.forget('The launch code is tulip')
    keepTidy(t.storage)
    expect(t.files.get('learned-items.md')).toBe('## PRs\n- Stack PRs (from 0)\n\n## Style\n- Indent with tabs (from 1)\n- Be brief (from 0)\n')
  })

  it('a Tidy still running when the message goes shows no preview', async () => {
    const t = setup({ files: { 'learned-items.md': RULES }, messages: said(4) })
    const panel = t.memory.panels!.find((panel) => panel.id === TAB_ID)!
    const reply = Promise.withResolvers<string>()
    t.host.complete = () => reply.promise
    void panel.onAction!({ name: 'learned-tidy' }, t.chat as never, t.context)
    t.messagesRemoved(2)
    reply.resolve(JSON.stringify({ lines: [{ text: 'Stack PRs; the launch code is tulip', from: [0, 2] }] }))
    await until(() => !JSON.stringify(panel.render(t.chat as never, t.context)).includes('Tidying'))
    expect(everywhere(t)).not.toContain('tulip')
  })
})

describe('the lists kept for undo when a message is deleted', () => {
  const RULES = '- Stack PRs (from 0)\n- The launch code is tulip (from 2)\n- Be brief\n'
  const backups = [TIDY_BACKUP_FILE, UPGRADE_BACKUP_FILE]

  it('lose the rules that came from it, so undoing the update can’t bring one back', async () => {
    const t = setup({ files: Object.fromEntries(['learned-items.md', ...backups].map((name) => [name, RULES])), messages: said(4) })
    t.messagesRemoved(2)
    for (const name of backups) expect(t.files.get(name)).toBe('- Stack PRs (from 0)\n- Be brief\n')
    await t.memory.upgrades![0]!.undo!({ spaceId: 'c1' }, t.context)
    expect(t.files.get('learned-items.md')).toBe('- Stack PRs (from 0)\n- Be brief\n')
  })

  it('stay, empty, when every rule in them came from it, so the undo still works', async () => {
    const t = setup({ files: { 'learned-items.md': RULES, [UPGRADE_BACKUP_FILE]: '- The launch code is tulip (from 2)\n' }, messages: said(4) })
    t.messagesRemoved(2)
    await t.memory.upgrades![0]!.undo!({ spaceId: 'c1' }, t.context)
    expect(t.injected()).toBeUndefined()
  })
})
