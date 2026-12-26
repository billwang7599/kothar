// What Memory's services promise each other and the user's files, through the extension as Kothar runs it: each model
// call gets its own instructions (the user's edit of them where there is one), and Learned's old files move the first
// time Learned is read, never at start. A stub host and a scripted model; no real model is called.
import type { ChatSummary, CompletionRequest, ExtensionContext, ExtensionStorage, ExtensionValues, MemoryMessage } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryExtension } from './index.ts'

const at = (id: number) => new Date(Date.UTC(2026, 11, 25) + id * 60_000).toISOString()
const said = (count: number, chars = 40): MemoryMessage[] =>
  Array.from({ length: count }, (_, id) => ({ id, at: at(id), kind: id % 2 ? 'talk' : 'user', text: `message ${id} `.padEnd(chars, '.') }))

const open: ReturnType<typeof createMemoryExtension>[] = []
afterEach(() => {
  for (const memory of open.splice(0)) void memory.onStop?.({} as ExtensionContext)
})

function setup(options: { files?: Record<string, string>; values?: ExtensionValues; prompts?: Record<string, string>; messages?: MemoryMessage[]; global?: string } = {}) {
  const files = new Map(Object.entries(options.files ?? {}))
  const calls: CompletionRequest[] = []
  const prompts: Record<string, string> = { ...options.prompts }
  const messages = options.messages ?? said(2)
  const chat = { id: 'c1', name: 'App' } as ChatSummary
  const storage: ExtensionStorage = {
    dir: '/nowhere/c1',
    read: (name) => files.get(name),
    write: (name, text) => void files.set(name, text),
    append: (name, text) => void files.set(name, (files.get(name) ?? '') + text),
    remove: (name) => void files.delete(name),
    list: () => [],
  }
  const memory = createMemoryExtension({ debounceMs: 0, minChars: 1, learnedDebounceMs: 0, learnedMergeDebounceMs: 0 })
  open.push(memory)
  const host = {
    chats: () => [chat],
    chat: (id: string) => (id === chat.id ? chat : undefined),
    messages: () => messages,
    read: () => [{ at: at(0) }],
    chatStorage: () => storage,
    now: () => new Date(at(100)),
    error() {},
    refresh() {},
    globalInstructions: () => options.global ?? '',
    // As the core does: the user's edit, else the default the extension declared.
    prompt: (id: string) => prompts[id] ?? memory.prompts!.find((prompt) => prompt.id === id)!.text,
    async complete(request: CompletionRequest) {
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
  return { memory, files, calls, prompts, context, learn, turn, injected }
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
