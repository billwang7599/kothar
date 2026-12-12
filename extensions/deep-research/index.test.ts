import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatSummary, Extension, ExtensionHost, ExtensionValues, ExtensionView } from '@kothar/extension-api'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { ClientMessage, CoreMessage, EngineEvent } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { afterEach, describe, expect, it } from 'vitest'
import { inZone } from './test-core.ts'
import home from '../home/index.ts'
import { createPlanExtension } from '../plan/index.ts'
import { createDeepResearchExtension, PLAN_SCHEMA, WRITE_SCHEMA, type Outcome } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const PAGE = '<title>Alphabet</title><p>Alpha is the first letter of the Greek alphabet.</p>'
const WORKER_REPLY = `<findings>${JSON.stringify({
  findings: [{ claim: 'Alpha comes first', quote: 'Alpha is the first letter of the Greek alphabet', url: 'https://a.test/', title: 'A' }],
})}</findings>`

// The fake engine: a research worker (its prompt says so) replies with findings; any other chat's turn replies Done,
// unless `hold` is set, when it runs until released, as a turn does while a tool runs.
type Hold = { on: boolean; release?: () => void; workers?: boolean; releaseWorkers: (() => void)[] }

function engine(hold: Hold) {
  const base = createFakeAdapter([], 0)
  const prompts: string[] = []
  const adapter: typeof base = {
    ...base,
    start(_machine, _options, emit: (event: EngineEvent) => void) {
      let active = false
      const finish = (text: string) => {
        if (!active) return
        active = false
        emit({ type: 'text.completed', text })
        emit({ type: 'turn.completed' })
      }
      return {
        prompt(text: string) {
          prompts.push(text)
          active = true
          emit({ type: 'turn.started' })
          if (text.includes("Kothar's Deep Research")) {
            if (hold.workers) return void hold.releaseWorkers.push(() => finish(WORKER_REPLY))
            return void setTimeout(() => finish(WORKER_REPLY), 5)
          }
          if (hold.on) hold.release = () => finish('Done')
          else setTimeout(() => finish('Done'), 5)
        },
        respond() {},
        answer() {},
        interrupt() {
          if (!active) return
          active = false
          emit({ type: 'turn.completed', error: 'Interrupted' })
        },
        close() {
          active = false
        },
      }
    },
  }
  return { adapter, prompts }
}

async function core(settings: Record<string, string | number | boolean> = {}, others: Extension[] = []) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-deep-research-')))
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const hold: Hold = { on: false, releaseWorkers: [] }
  const { adapter, prompts } = engine(hold)
  let host: ExtensionHost | undefined
  let values: ExtensionValues = {}
  const extension: Extension = createDeepResearchExtension({
    complete: async (_host, request) => {
      if (request.schema === PLAN_SCHEMA) return JSON.stringify({ subQuestions: ['Which letter is first?', 'Which is second?'], sources: ['encyclopedias'] })
      if (request.schema === WRITE_SCHEMA) {
        return JSON.stringify({ summary: [{ text: 'Alpha is first', cites: ['F1'] }], sections: [{ heading: 'Order', points: [{ text: 'Alpha leads', cites: ['F1'] }] }], disagreements: [], confidence: { level: 'medium', why: 'One source' }, openQuestions: [] })
      }
      return JSON.stringify({ gaps: [], contradictions: [] })
    },
    fetchPage: async (url) => {
      if (url !== 'https://a.test/') throw new Error('HTTP 404')
      return { body: PAGE, contentType: 'text/html' }
    },
  })
  const onStart = extension.onStart!
  extension.onStart = (context) => {
    host = context.host
    values = context.values
    return onStart(context)
  }
  const kothar = await startCore({ env, adapters: [adapter], extensions: [extension, ...others], machine: sandboxingMachine })
  cleanups.push(async () => {
    await kothar.close(true)
    rmSync(garage, { recursive: true, force: true })
  })
  const messages: CoreMessage[] = []
  kothar.core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => kothar.core.handle(m, (r) => messages.push(r)) as unknown as Promise<void> | undefined
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'extension.setEnabled', extensionId: 'deep-research', enabled: true })
  for (const [key, value] of Object.entries(settings)) handle({ type: 'extension.setValue', extensionId: 'deep-research', key, value })
  await until(() => host !== undefined)
  const chats = () => kothar.core.chats()
  const chat = (id: string) => chats().find((c) => c.id === id)!
  const create = (name = 'Space') => {
    handle({ type: 'chat.create', name })
    return chats().findLast((c) => c.name === name)!.id
  }
  const send = async (chatId: string, text: string) => {
    handle({ type: 'chat.send', chatId, text })
    await until(() => chat(chatId).status === 'idle' && !chat(chatId).queue.length)
  }
  const toggles = (chatId: string) => {
    handle({ type: 'context.get', chatId })
    const listed = messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === chatId)
    return listed?.type === 'chat.extensions' ? listed.toggles : undefined
  }
  const flip = (chatId: string, on: boolean) => handle({ type: 'extension.toggle', chatId, extension: 'deep-research', toggle: 'research', on })
  // The deep_research tool, as the Kothar MCP server runs it for the chat's agent. Waiting for the report unless told
  // otherwise (more: {} runs it as an agent does by default, in the background).
  const callTool = (chatId: string, question: string, more: Record<string, unknown> = { wait: true }) => {
    const tool = extension.tools!.find((t) => t.name === 'deep_research')!
    const caller: ChatSummary = { id: chatId, name: chat(chatId).name, engine: 'fake' }
    return tool.run({ question, ...more }, { caller, values: { ...values, ...settings }, host: host! }) as Promise<Outcome>
  }
  return { garage, messages, handle, chats, chat, create, send, toggles, flip, callTool, prompts, hold, extension, host: () => host! }
}

describe('the Deep research toggle', () => {
  it('sits in each chat’s composer, off, and keeps each chat’s state apart', async () => {
    const t = await core()
    const a = t.create('A')
    const b = t.create('B')
    expect(t.toggles(a)).toEqual([expect.objectContaining({ extension: 'deep-research', id: 'research', label: 'Research', icon: 'search', on: false })])
    await t.flip(a, true)
    expect(t.toggles(a)).toMatchObject([{ on: true }])
    expect(t.toggles(b)).toMatchObject([{ on: false }])
    expect(t.chat(a).toggles).toEqual({ 'deep-research': { research: true } })
    expect(t.chat(b).toggles).toBeUndefined()
  })

  it('turns the message sent with it into a deep_research request, once, and leaves others alone', async () => {
    const t = await core()
    const on = t.create('On')
    const off = t.create('Off')
    await t.flip(on, true)
    await t.send(on, 'Which Greek letter comes first?')
    await t.send(off, 'Which Greek letter comes second?')
    const researched = t.prompts.filter((p) => p.includes('Call the deep_research tool'))
    expect(researched).toHaveLength(1)
    expect(researched[0]).toContain('Which Greek letter comes first?')
    // One-shot: the message took it, so the next one is left alone and the composer is back to no mode.
    expect(t.toggles(on)).toEqual([expect.objectContaining({ id: 'research', on: false })])
    await t.send(on, 'Thanks')
    expect(t.prompts.filter((p) => p.includes('Call the deep_research tool'))).toHaveLength(1)
    // The log keeps what the user typed.
    expect(t.chat(on).entries.filter((e) => e.type === 'user.message').map((e) => (e as { text: string }).text)).toContain('Which Greek letter comes first?')
  })

  // Home is the Home extension's own chat (chat.extension is 'home'), but it's still a chat the user types in.
  it('sits in Home’s composer too, and researches from there', async () => {
    const t = await core({ askFirst: false, depth: 'quick' }, [home])
    await until(() => t.chats().some((c) => c.extension === 'home'))
    const main = t.chats().find((c) => c.extension === 'home')!.id
    expect(t.toggles(main)).toEqual([expect.objectContaining({ extension: 'deep-research', id: 'research', label: 'Research', on: false })])
    const listed = t.messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === main)
    expect(listed?.type === 'chat.extensions' && listed.panels.map((p) => p.id)).toEqual(expect.arrayContaining(['report', 'history']))
    expect(listed?.type === 'chat.extensions' && listed.noteViews).toEqual([{ extension: 'deep-research', id: 'run' }])
    await t.flip(main, true)
    await t.send(main, 'Which Greek letter comes first?')
    expect(t.prompts.filter((p) => p.includes('Call the deep_research tool'))).toHaveLength(1)
    const outcome = await t.callTool(main, 'Greek letters?')
    expect(outcome).toMatchObject({ status: 'done', sources: 1 })
    await until(() => !t.chats().some((c) => c.parentId === main))
  })

  it('gives Home the whole experience: subagent workers and the live card with its report link', async () => {
    const t = await core({ askFirst: false, depth: 'quick', showWorkers: true }, [home])
    await until(() => t.chats().some((c) => c.extension === 'home'))
    const main = t.chats().find((c) => c.extension === 'home')!.id
    const panels = () => {
      t.handle({ type: 'context.get', chatId: main })
      const listed = t.messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === main)
      return listed?.type === 'chat.extensions' ? listed : undefined
    }
    expect(panels()?.panels.map((p) => p.id)).not.toContain('research')
    expect(panels()?.noteViews).toEqual([{ extension: 'deep-research', id: 'run' }])
    expect(await t.callTool(main, 'Greek letters?')).toMatchObject({ status: 'done', sources: 1 })
    await until(() => !t.chats().some((c) => c.parentId === main))
    // Its workers show as subagents in Home, quietly.
    const reports = t.chat(main).entries.filter((e) => e.type === 'worker.report')
    expect(reports).toHaveLength(2)
    expect(reports.every((e) => (e as { quiet?: true }).quiet === true)).toBe(true)
    expect(t.chat(main).queue).toEqual([])
    // Its live card is in Home, and becomes the report's link, which opens beside the chat.
    const runId = readRunId(t.garage, main)
    expect(t.chat(main).entries.findLast((e) => e.type === 'extension.note')).toMatchObject({ view: { id: 'run', key: runId } })
    await t.handle({ type: 'extension.noteView.get', chatId: main, extension: 'deep-research', noteView: 'run', key: runId })
    const drawn = t.messages.findLast((m) => m.type === 'extension.noteView' && m.key === runId)
    expect(drawn?.type === 'extension.noteView' && JSON.stringify(drawn.view)).toContain('Open report')
    await t.handle({ type: 'extension.noteView.action', chatId: main, extension: 'deep-research', noteView: 'run', key: runId, action: { name: 'report' } })
    expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.show', chatId: main, panel: 'report', placement: 'dock' }))
    expect(panels()?.panels.map((p) => p.id)).not.toContain('research')
  })

  it('goes from the composer when the extension is turned off', async () => {
    const t = await core()
    const id = t.create()
    await t.flip(id, true)
    t.handle({ type: 'extension.setEnabled', extensionId: 'deep-research', enabled: false })
    expect(t.toggles(id)).toBeUndefined()
    await t.send(id, 'Which Greek letter comes first?')
    expect(t.prompts.some((p) => p.includes('Call the deep_research tool'))).toBe(false)
  })
})

describe('the deep_research tool', () => {
  it('researches with quiet workers under the space and saves a cited report, without waking the space', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    const outcome = await t.callTool(space, 'Greek letters?')
    expect(outcome).toMatchObject({ status: 'done', sources: 1, summary: 'Alpha is first [1]', report: { kind: 'file' } })
    const report = readFileSync(outcome.report!.ref, 'utf8')
    expect(report).toContain('- Alpha leads [1]')
    expect(report).toContain('1. [Alphabet](https://a.test/)')
    // The workers asked each sub-question, reported to the extension and went.
    expect(t.prompts.filter((p) => p.includes("Kothar's Deep Research"))).toHaveLength(2)
    await until(() => !t.chats().some((c) => c.parentId === space))
    expect(t.chat(space).entries.some((e) => e.type === 'worker.report')).toBe(false)
    expect(t.chat(space).queue).toEqual([])
    // Its live card in the chat, and the run's evidence kept.
    const runId = readRunId(t.garage, space)
    expect(t.chat(space).entries.filter((e) => e.type === 'extension.note')).toEqual([
      expect.objectContaining({ extension: 'deep-research', view: { id: 'run', key: runId }, text: 'Greek letters?' }),
    ])
    expect(existsSync(join(t.garage, 'chats', space, 'deep-research'))).toBe(true)
  })

  it('shows its workers as subagents with the setting on: each report folds in the chat, without waking it', async () => {
    const t = await core({ askFirst: false, depth: 'quick', showWorkers: true })
    const space = t.create()
    const outcome = await t.callTool(space, 'Greek letters?')
    expect(outcome).toMatchObject({ status: 'done', sources: 1 })
    await until(() => !t.chats().some((c) => c.parentId === space))
    const reports = t.chat(space).entries.filter((e) => e.type === 'worker.report')
    expect(reports).toHaveLength(2)
    expect(reports[0]).toMatchObject({ quiet: true, text: expect.stringContaining('<findings>') })
    // Logged for the user only: nothing queued, no turn of the space's agent.
    expect(t.chat(space).queue).toEqual([])
    expect(t.chat(space).entries.some((e) => e.type === 'turn.started')).toBe(false)
    expect(t.chat(space).status).toBe('idle')
  })

  it('runs its workers on the list Workers use picks: Planning only while Plan declares it, else Searching', async () => {
    const rolesOf = async (others: Extension[]) => {
      const t = await core({ askFirst: false, depth: 'quick', workerRole: 'planning' }, others)
      const space = t.create()
      expect(await t.callTool(space, 'Greek letters?')).toMatchObject({ status: 'done' })
      return t.messages.flatMap((m) => (m.type === 'chat.added' && m.chat.parentId === space ? [m.chat.role] : []))
    }
    expect(await rolesOf([])).toEqual(['searching', 'searching'])
    expect(await rolesOf([createPlanExtension()])).toEqual(['planning', 'planning'])
  })

  it('shows its workers as subagents in Home too', async () => {
    const t = await core({ askFirst: false, depth: 'quick', showWorkers: true }, [home])
    await until(() => t.chats().some((c) => c.extension === 'home'))
    const main = t.chats().find((c) => c.extension === 'home')!.id
    expect(await t.callTool(main, 'Greek letters?')).toMatchObject({ status: 'done', sources: 1 })
    await until(() => !t.chats().some((c) => c.parentId === main))
    const reports = t.chat(main).entries.filter((e) => e.type === 'worker.report')
    expect(reports).toHaveLength(2)
    expect(reports.every((e) => (e as { quiet?: true }).quiet === true)).toBe(true)
    expect(t.chat(main).queue).toEqual([])
    expect(t.chat(main).status).toBe('idle')
  })

  it('shows its workers as subagents with agents kept from starting workers: the setting needs nothing else', async () => {
    const t = await core({ askFirst: false, depth: 'quick', showWorkers: true })
    t.handle({ type: 'workers.set', start: false })
    const listed = t.messages.findLast((m) => m.type === 'extension.updated' && m.extension.id === 'deep-research')
    expect(listed?.type === 'extension.updated' && listed.extension.blockedSettings).toBeUndefined()
    const space = t.create()
    expect(await t.callTool(space, 'Greek letters?')).toMatchObject({ status: 'done', sources: 1 })
    await until(() => !t.chats().some((c) => c.parentId === space))
    expect(t.chat(space).entries.filter((e) => e.type === 'worker.report')).toHaveLength(2)
  })

  it('counts its workers toward Settings → Workers: over the limit they wait for a slot, then run', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    t.handle({ type: 'workers.set', limit: 1 })
    const space = t.create()
    t.hold.workers = true
    const done = t.callTool(space, 'Greek letters?')
    await until(() => t.hold.releaseWorkers.length === 1)
    const children = () => t.chats().filter((c) => c.parentId === space)
    await until(() => children().length === 2)
    expect(children().filter((c) => c.status !== 'idle')).toHaveLength(1)
    expect(children().find((c) => c.status === 'idle')?.queue).toHaveLength(1)
    t.hold.releaseWorkers.splice(0).forEach((release) => release())
    await until(() => t.hold.releaseWorkers.length === 1)
    t.hold.releaseWorkers.splice(0).forEach((release) => release())
    expect(await done).toMatchObject({ status: 'done', sources: 1 })
  })

  it('runs inside a worker with no plan to approve, its searches below that worker, even at a limit of 1', async () => {
    const t = await core({ depth: 'quick' })
    t.handle({ type: 'workers.set', limit: 1 })
    const space = t.create()
    // A worker the space's agent started, mid-turn while it runs deep_research (its one slot is taken).
    t.hold.on = true
    const worker = t.host().createChat({ name: 'Researcher', parentId: space }).id
    t.host().send(worker, 'Look into Greek letters')
    await until(() => t.chat(worker).status === 'running')
    // A worker waits for its report without being told to: it goes once its turn ends.
    const outcome = await t.callTool(worker, 'Greek letters?', {})
    expect(outcome).toMatchObject({ status: 'done', sources: 1 })
    // Its searches ran below it, not below the space, so they never waited for the worker's own slot.
    expect(t.messages.some((m) => m.type === 'chat.added' && m.chat.parentId === worker)).toBe(true)
    expect(t.messages.some((m) => m.type === 'chat.added' && m.chat.parentId === space && m.chat.id !== worker)).toBe(false)
    expect(t.chat(worker).waits ?? []).toEqual([])
    t.hold.release?.()
  })

  it('shows the plan on the chat’s bar while its turn runs, and Start goes on', async () => {
    const t = await core({ depth: 'quick' })
    const space = t.create()
    t.hold.on = true
    t.handle({ type: 'chat.send', chatId: space, text: 'Research Greek letters' })
    await until(() => t.chat(space).status === 'running')
    const done = t.callTool(space, 'Greek letters?')
    await until(() => (t.chat(space).waits ?? []).length > 0)
    expect(t.chat(space).waits).toMatchObject([{ extension: 'deep-research', text: expect.stringContaining('2 sub-questions'), buttons: [{ id: 'start' }, { id: 'edit' }, { id: 'cancel' }] }])
    expect(t.prompts.some((p) => p.includes("Kothar's Deep Research"))).toBe(false)
    await t.handle({ type: 'extension.wait.answer', chatId: space, extension: 'deep-research', button: 'start' })
    expect(t.chat(space).waits ?? []).toEqual([])
    expect(await done).toMatchObject({ status: 'done' })
    t.hold.release?.()
  })

  it('starts only the plan the bar asks about when two wait on one chat, then asks about the other', async () => {
    const t = await core({ depth: 'quick' })
    const space = t.create()
    t.hold.on = true
    t.handle({ type: 'chat.send', chatId: space, text: 'Research two things' })
    await until(() => t.chat(space).status === 'running')
    const barText = () => (t.chat(space).waits ?? []).map((w) => w.text).join(' ')
    const runs = () =>
      readdirSync(join(t.garage, 'chats', space, 'deep-research'))
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(join(t.garage, 'chats', space, 'deep-research', f), 'utf8')) as { question: string; phase: string; startedBy?: string })
    const runOf = (question: string) => runs().find((r) => r.question === question)
    const first = t.callTool(space, 'Alpha question?')
    await until(() => barText().includes('Alpha question'))
    const second = t.callTool(space, 'Beta question?')
    await until(() => barText().includes('Beta question'))
    // The bar asks about Beta: its Start starts Beta, not Alpha, which was asked first.
    await t.handle({ type: 'extension.wait.answer', chatId: space, extension: 'deep-research', button: 'start' })
    await until(() => runOf('Alpha question?')?.phase !== 'awaiting' || runOf('Beta question?')?.phase !== 'awaiting')
    expect(runOf('Alpha question?')).toMatchObject({ phase: 'awaiting' })
    expect(await second).toMatchObject({ status: 'done' })
    expect(runOf('Beta question?')).toMatchObject({ phase: 'done', startedBy: 'bar' })
    expect(runOf('Alpha question?')!.startedBy).toBeUndefined()
    // Alpha still waits, so the bar asks about it now.
    await until(() => barText().includes('Alpha question'))
    await t.handle({ type: 'extension.wait.answer', chatId: space, extension: 'deep-research', button: 'cancel' })
    expect(await first).toMatchObject({ status: 'cancelled' })
    t.hold.release?.()
  })

  it('records that the agent started a run it didn’t have to ask about', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    const outcome = await t.callTool(space, 'Greek letters?')
    const saved = JSON.parse(readFileSync(join(t.garage, 'chats', space, 'deep-research', `${outcome.run}.json`), 'utf8'))
    expect(saved.startedBy).toBe('agent')
  })

  it('does nothing on Cancel', async () => {
    const t = await core({ depth: 'quick' })
    const space = t.create()
    t.hold.on = true
    t.handle({ type: 'chat.send', chatId: space, text: 'Research Greek letters' })
    await until(() => t.chat(space).status === 'running')
    const done = t.callTool(space, 'Greek letters?')
    await until(() => (t.chat(space).waits ?? []).length > 0)
    await t.handle({ type: 'extension.wait.answer', chatId: space, extension: 'deep-research', button: 'cancel' })
    expect(await done).toMatchObject({ status: 'cancelled' })
    expect(t.prompts.some((p) => p.includes("Kothar's Deep Research"))).toBe(false)
    t.hold.release?.()
  })

  it('isn’t offered to its own workers, which show under the space while they run', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    t.hold.workers = true
    const done = t.callTool(space, 'Greek letters?')
    await until(() => t.hold.releaseWorkers.length === 2)
    const workers = t.chats().filter((c) => c.parentId === space)
    expect(workers.map((w) => w.name)).toEqual(['Research: Which letter is first?', 'Research: Which is second?'])
    const tool = t.extension.tools![0]!
    expect(tool.offered({ id: space, name: 'Space', engine: 'fake' })).toBe(true)
    expect(workers.map((w) => tool.offered({ id: w.id, name: w.name, engine: 'fake', parentId: space, worker: true }))).toEqual([false, false])
    for (const release of t.hold.releaseWorkers) release()
    await done
  })

  it('stops its workers and writes a partial report when stopped from the Research popup', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    t.hold.workers = true
    const done = t.callTool(space, 'Greek letters?')
    await until(() => t.hold.releaseWorkers.length === 2)
    const runId = readRunId(t.garage, space)
    await t.handle({ type: 'extension.panel.action', chatId: space, extension: 'deep-research', panel: 'history', action: { name: 'stop', value: { space, run: runId } } })
    const outcome = await done
    expect(outcome.status).toBe('partial')
    expect(readFileSync(outcome.report!.ref, 'utf8')).toContain('**Partial report.** You stopped it.')
    await until(() => !t.chats().some((c) => c.parentId === space))
  })
})

function readRunIdOrNone(garage: string, space: string): string | undefined {
  const dir = join(garage, 'chats', space, 'deep-research')
  return existsSync(dir) ? readdirSync(dir).find((name) => name.endsWith('.json'))?.slice(0, -'.json'.length) : undefined
}

function readRunId(garage: string, space: string): string {
  const dir = join(garage, 'chats', space, 'deep-research')
  return readdirSync(dir).find((name) => name.endsWith('.json'))!.slice(0, -'.json'.length)
}

describe('research in the background', () => {
  type Started = { status: string; run: string; question: string; note: string }
  const fromResearch = (e: { type: string }) => e.type === 'worker.report' && (e as { from?: string }).from === 'deep-research'

  it('returns at once with the run’s id, and the chat goes on while it runs', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    t.hold.workers = true
    const started = (await t.callTool(space, 'Greek letters?', {})) as unknown as Started
    expect(started).toMatchObject({ status: 'started', question: 'Greek letters?', note: expect.stringContaining('the report will arrive in this chat') })
    expect(started.run).toBe(readRunIdOrNone(t.garage, space))
    // Still researching, and the chat takes a message meanwhile.
    await until(() => t.hold.releaseWorkers.length === 2)
    await t.send(space, 'Something else while it runs')
    expect(t.chat(space).entries.some(fromResearch)).toBe(false)
    for (const release of t.hold.releaseWorkers.splice(0)) release()
    await until(() => t.chat(space).entries.some(fromResearch))
  })

  it('hands its report to the chat that asked when it’s done, which wakes its agent', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    const started = (await t.callTool(space, 'Greek letters?', {})) as unknown as Started
    await until(() => t.chat(space).entries.some(fromResearch))
    const report = t.chat(space).entries.find(fromResearch) as { name: string; text: string; error?: string; chatId: string }
    expect(report).toMatchObject({ name: 'Greek letters?', chatId: 'deep-research' })
    expect(report.error).toBeUndefined()
    expect(report.text).toContain(`Research ${started.run}: Greek letters?`)
    expect(report.text).toContain('Alpha is first [1]')
    expect(report.text).toMatch(/Report saved as the file .*research\/.*\.md/)
    // The report started a turn: its agent reads it, to tell the user.
    await until(() => t.chat(space).status === 'idle' && t.chat(space).entries.some((e) => e.type === 'turn.completed'))
    const woke = t.prompts.find((p) => p.includes('Report from the deep-research extension, "Greek letters?"'))
    expect(woke).toContain('Alpha is first [1]')
    expect(t.chat(space).queue).toEqual([])
  })

  it('queues its report behind a running turn, as a worker’s', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    t.hold.on = true
    t.handle({ type: 'chat.send', chatId: space, text: 'Research Greek letters, then keep going' })
    await until(() => t.chat(space).status === 'running')
    await t.callTool(space, 'Greek letters?', {})
    await until(() => t.chat(space).queue.length === 1)
    expect(t.chat(space).queue[0]).toMatchObject({ report: { name: 'Greek letters?', from: 'deep-research' } })
    t.hold.on = false
    t.hold.release?.()
    await until(() => t.chat(space).entries.some(fromResearch) && t.chat(space).status === 'idle')
    expect(t.chat(space).queue).toEqual([])
  })

  it('hands over a failure the same way, with why', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    t.hold.workers = true
    await t.callTool(space, 'Greek letters?', {})
    await until(() => t.hold.releaseWorkers.length === 2)
    // Its record can't be saved any more, so the run fails.
    const runs = join(t.garage, 'chats', space, 'deep-research')
    chmodSync(runs, 0o500)
    cleanups.push(() => chmodSync(runs, 0o700))
    for (const release of t.hold.releaseWorkers.splice(0)) release()
    await until(() => t.chat(space).entries.some(fromResearch))
    const report = t.chat(space).entries.find(fromResearch) as { text: string; error?: string }
    expect(report.error).toBeTruthy()
    expect(report.text).toContain('It failed:')
    await until(() => t.prompts.some((p) => p.includes('Report from the deep-research extension') && p.includes('It ended early:')))
  })

  it('shows the plan in its card, not the bar, and Cancel tells no one', async () => {
    const t = await core({ depth: 'quick' })
    const space = t.create()
    const started = (await t.callTool(space, 'Greek letters?', {})) as unknown as Started
    expect(started.note).toContain('Its plan waits for the user’s Start')
    await until(() => t.chat(space).entries.some((e) => e.type === 'extension.note'))
    const phase = () => JSON.parse(readFileSync(join(t.garage, 'chats', space, 'deep-research', `${started.run}.json`), 'utf8')).phase
    await until(() => phase() === 'awaiting')
    expect(t.chat(space).waits ?? []).toEqual([])
    await t.handle({ type: 'extension.noteView.action', chatId: space, extension: 'deep-research', noteView: 'run', key: started.run, action: { name: 'cancel' } })
    await until(() => phase() === 'cancelled')
    // real-time: absence check: a cancelled run posts nothing later
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(t.chat(space).entries.some(fromResearch)).toBe(false)
    expect(t.chat(space).status).toBe('idle')
  })

  it('still blocks with wait: true, returning the report once it’s written and handing nothing over', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    t.hold.workers = true
    let settled = false
    const done = t.callTool(space, 'Greek letters?', { wait: true }).then((o) => ((settled = true), o))
    await until(() => t.hold.releaseWorkers.length === 2)
    // real-time: absence check: the call must still be waiting
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    for (const release of t.hold.releaseWorkers.splice(0)) release()
    expect(await done).toMatchObject({ status: 'done', sources: 1, summary: 'Alpha is first [1]' })
    // real-time: absence check: a waited-for run posts nothing later
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(t.chat(space).entries.some(fromResearch)).toBe(false)
  })
})

describe('a deleted space', () => {
  it('takes its research with it', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    const other = t.create('Other')
    await t.callTool(space, 'Greek letters?')
    await t.callTool(other, 'Greek letters?')
    // In each space's own folder.
    const runs = (id: string) => join(t.garage, 'chats', id, 'deep-research')
    expect(existsSync(runs(space))).toBe(true)
    await until(() => !t.chats().some((c) => c.parentId === space) && t.chat(space).status === 'idle')
    t.handle({ type: 'chat.delete', chatId: space })
    await until(() => !existsSync(join(t.garage, 'chats', space)))
    expect(existsSync(runs(other))).toBe(true)
    const index = JSON.parse(readFileSync(join(t.garage, 'extensions', 'deep-research', 'index.json'), 'utf8')) as Record<string, { spaceId: string }>
    expect(Object.values(index).map((r) => r.spaceId)).toEqual([other])
  })
})

describe('Research in the chat', () => {
  const panelView = (t: Awaited<ReturnType<typeof core>>, chatId: string, panel: string) => {
    const drawn = t.messages.findLast((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === panel)
    return drawn?.type === 'extension.panel' ? JSON.stringify(drawn.view ?? drawn.error) : ''
  }
  // The run's card as the chat's window last asked for it.
  const card = async (t: Awaited<ReturnType<typeof core>>, chatId: string, key: string) => {
    await t.handle({ type: 'extension.noteView.get', chatId, extension: 'deep-research', noteView: 'run', key })
    const drawn = t.messages.findLast((m) => m.type === 'extension.noteView' && m.chatId === chatId && m.key === key)
    return drawn?.type === 'extension.noteView' ? JSON.stringify(drawn.view ?? drawn.error) : ''
  }
  const act = (t: Awaited<ReturnType<typeof core>>, chatId: string, key: string, action: { name: string; value?: unknown }) =>
    t.handle({ type: 'extension.noteView.action', chatId, extension: 'deep-research', noteView: 'run', key, action } as ClientMessage)
  const panelsOf = (t: Awaited<ReturnType<typeof core>>, chatId: string) => {
    t.handle({ type: 'context.get', chatId })
    const listed = t.messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === chatId)
    return listed?.type === 'chat.extensions' ? listed.panels : []
  }

  it('puts a live card in the chat as a run starts: the plan, then its progress, then the report’s link', async () => {
    const t = await core()
    const space = t.create()
    // New research is a button in the Research popup.
    await t.handle({ type: 'extension.panel.action', chatId: space, extension: 'deep-research', panel: 'history', action: { name: 'compose' } })
    await t.handle({ type: 'extension.panel.get', chatId: space, extension: 'deep-research', panel: 'history' })
    await until(() => panelView(t, space, 'history').includes('What should be researched?'))
    await t.handle({ type: 'extension.panel.action', chatId: space, extension: 'deep-research', panel: 'history', action: { name: 'depth', value: 'quick' } })
    await t.handle({ type: 'extension.panel.action', chatId: space, extension: 'deep-research', panel: 'history', action: { name: 'start-new', value: { question: 'Greek letters?' } } })
    expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.close', chatId: space, panel: 'history' }))
    // The popup shows the list again next time.
    await t.handle({ type: 'extension.panel.get', chatId: space, extension: 'deep-research', panel: 'history' })
    await until(() => panelView(t, space, 'history').includes('No research') || panelView(t, space, 'history').includes('Greek letters?'))
    expect(panelView(t, space, 'history')).not.toContain('What should be researched?')
    expect(t.messages).not.toContainEqual(expect.objectContaining({ type: 'extension.panel.show', panel: 'report' }))
    await until(() => readRunIdOrNone(t.garage, space) !== undefined)
    const runId = readRunId(t.garage, space)
    expect(t.chat(space).entries.findLast((e) => e.type === 'extension.note')).toMatchObject({ extension: 'deep-research', view: { id: 'run', key: runId } })
    await until(async () => (await card(t, space, runId)).includes('Plan waiting for you'))
    expect(await card(t, space, runId)).toContain('Which letter is first?')
    // No bar: nothing's running in the chat to hold it. Start is in the card.
    expect(t.chat(space).waits ?? []).toEqual([])
    t.hold.workers = true
    await act(t, space, runId, { name: 'start' })
    await until(() => t.hold.releaseWorkers.length === 2)
    await until(async () => (await card(t, space, runId)).includes('Researching 0 of 2'))
    expect(await card(t, space, runId)).toContain('"label":"Stop"')
    t.hold.releaseWorkers.shift()!()
    await until(async () => (await card(t, space, runId)).includes('Researching 1 of 2'))
    t.hold.releaseWorkers.shift()!()
    await until(async () => (await card(t, space, runId)).includes('Open report'))
    const done = await card(t, space, runId)
    expect(done).toContain('"text":"Report"')
    expect(done).not.toContain('"label":"Stop"')
    // The link opens the report beside the chat.
    await act(t, space, runId, { name: 'report' })
    expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.show', chatId: space, panel: 'report', placement: 'dock' }))
    await t.handle({ type: 'extension.panel.get', chatId: space, extension: 'deep-research', panel: 'report' })
    await until(() => panelView(t, space, 'report').includes('## Sources'))
  })

  it('stops a run from its card, which then links the partial report', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    t.hold.workers = true
    const done = t.callTool(space, 'Greek letters?')
    await until(() => t.hold.releaseWorkers.length === 2)
    const runId = readRunId(t.garage, space)
    await act(t, space, runId, { name: 'stop' })
    expect(await done).toMatchObject({ status: 'partial' })
    const stopped = await card(t, space, runId)
    expect(stopped).toContain('Partial report')
    expect(stopped).toContain('Open report')
  })

  it('opens the plan in the card for Edit on the bar', async () => {
    const t = await core({ depth: 'quick' })
    const space = t.create()
    t.hold.on = true
    t.handle({ type: 'chat.send', chatId: space, text: 'Research Greek letters' })
    await until(() => t.chat(space).status === 'running')
    const done = t.callTool(space, 'Greek letters?')
    await until(() => (t.chat(space).waits ?? []).length > 0)
    const runId = readRunId(t.garage, space)
    await t.handle({ type: 'extension.wait.answer', chatId: space, extension: 'deep-research', button: 'edit' })
    expect(t.chat(space).waits ?? []).toEqual([])
    await until(async () => (await card(t, space, runId)).includes('Sub-questions, one per line'))
    await act(t, space, runId, { name: 'start-edited', value: { subs: '1. Only this one?' } })
    expect(await done).toMatchObject({ status: 'done' })
    const asked = t.prompts.filter((p) => p.includes("Kothar's Deep Research"))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('Your sub-question: Only this one?')
    t.hold.release?.()
  })

  it('has one Research launcher and no tab, reads a report in it, and keeps Evidence and Delete in the card', async () => {
    const t = await core({ askFirst: false, depth: 'quick' })
    const space = t.create()
    const ours = () => panelsOf(t, space).filter((p) => p.extension === 'deep-research')
    const before = ours()
    expect(before.map((p) => p.id)).toEqual(['report', 'history'])
    expect(before).toEqual([
      expect.objectContaining({ id: 'report', placement: 'dock', tab: false }),
      expect.objectContaining({ id: 'history', title: 'Research', icon: 'search', placement: 'popup', launcher: true, shortcut: 'Mod+Shift+D' }),
    ])
    await t.callTool(space, 'Greek letters?')
    const runId = readRunId(t.garage, space)
    expect(ours().map((p) => p.id)).toEqual(['report', 'history'])
    await t.handle({ type: 'extension.panel.get', chatId: space, extension: 'deep-research', panel: 'history' })
    await until(() => panelView(t, space, 'history').includes('"type":"markdown"'))
    expect(panelView(t, space, 'history')).toContain('Greek letters?')
    // Beside chat hands it to the dock, and the popup closes.
    await t.handle({ type: 'extension.panel.action', chatId: space, extension: 'deep-research', panel: 'history', action: { name: 'beside', value: { space, run: runId } } })
    expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.show', chatId: space, panel: 'report', placement: 'dock' }))
    expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.close', chatId: space, panel: 'history' }))
    await t.handle({ type: 'extension.panel.get', chatId: space, extension: 'deep-research', panel: 'report' })
    await until(() => panelView(t, space, 'report').includes('## Sources'))
    await act(t, space, runId, { name: 'evidence', value: runId })
    await until(() => panelView(t, space, 'report').includes('Findings'))
    expect(panelView(t, space, 'report')).toContain('Alpha is the first letter of the Greek alphabet')
    await act(t, space, runId, { name: 'delete', value: runId })
    expect(existsSync(join(t.garage, 'chats', space, 'deep-research', `${runId}.json`))).toBe(false)
    expect(await card(t, space, runId)).toContain('This research was deleted.')
    expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.close', chatId: space, panel: 'report' }))
  })
})

// A finished or running run's record, written as the store writes one, for the Research popup's list.
function seedRun(garage: string, run: { id: string; spaceId: string; chatId?: string; question: string; phase: string; startedAt: string; depth?: string; partial?: string; summary?: string }) {
  const dir = join(garage, 'chats', run.spaceId, 'deep-research')
  mkdirSync(dir, { recursive: true })
  const record = {
    chatId: run.spaceId,
    depth: 'standard',
    round: 0,
    subQuestions: [],
    workers: [],
    findings: [],
    sources: {},
    limits: { parallel: 1, workers: 1, sources: 1, rounds: 0 },
    ...run,
  }
  writeFileSync(join(dir, `${run.id}.json`), JSON.stringify(record))
  if (run.summary !== undefined) writeFileSync(join(dir, `${run.id}.md`), `# ${run.question}`)
}

describe('the Research popup', () => {
  type Item = { key: string; label: string; detail?: string; badges?: { text: string }[]; button?: { label: string }; action?: { name: string; value: unknown } }
  const nodes = (view: ExtensionView): ExtensionView[] => {
    const children = view.type === 'stack' || view.type === 'row' || view.type === 'card' ? view.children : view.type === 'split' ? [view.side, view.main] : []
    return [view, ...children.flatMap(nodes)]
  }
  // The list's rows, else its empty text, else the empty state's title.
  const items = async (t: Awaited<ReturnType<typeof core>>, chatId: string): Promise<Item[] | string> => {
    await t.handle({ type: 'extension.panel.get', chatId, extension: 'deep-research', panel: 'history' })
    const drawn = t.messages.findLast((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === 'history')
    const view = drawn?.type === 'extension.panel' ? drawn.view : undefined
    if (!view) return JSON.stringify(drawn?.type === 'extension.panel' && drawn.error)
    const list = nodes(view).find((n) => n.type === 'list')
    if (list?.type === 'list') return list.items.length ? (list.items as Item[]) : (list.empty ?? '')
    const empty = nodes(view).find((n) => n.type === 'empty')
    return empty?.type === 'empty' ? (empty.title ?? empty.text) : JSON.stringify(view)
  }
  const act = (t: Awaited<ReturnType<typeof core>>, chatId: string, action: { name: string; value?: unknown }) =>
    t.handle({ type: 'extension.panel.action', chatId, extension: 'deep-research', panel: 'history', action } as ClientMessage)

  it('is the one sidebar launcher', async () => {
    const t = await core()
    const space = t.create()
    t.handle({ type: 'context.get', chatId: space })
    const listed = t.messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === space)
    const panels = listed?.type === 'chat.extensions' ? listed.panels : []
    expect(panels.map((p) => p.id)).not.toContain('new')
    expect(panels.filter((p) => p.launcher)).toEqual([expect.objectContaining({ id: 'history', title: 'Research', icon: 'search', placement: 'popup', shortcut: 'Mod+Shift+D' })])
  })

  it('says when there is no research yet', async () => {
    const t = await core()
    const space = t.create()
    expect(await items(t, space)).toBe('No research in this space yet')
    await act(t, space, { name: 'folder', value: null })
    expect(await items(t, space)).toBe('No research yet')
  })

  it('lists every run in every space and Home, newest first, with its status, where it is and its date', async () => {
    // The dates below read as UTC's: pinned, so a machine far east or west of it doesn't show them a day off.
    inZone('UTC')
    const t = await core({}, [home])
    await until(() => t.chats().some((c) => c.extension === 'home'))
    const main = t.chats().find((c) => c.extension === 'home')!.id
    const a = t.create('Alpha space')
    const b = t.create('Beta space')
    seedRun(t.garage, { id: 'r1', spaceId: a, question: 'Oldest question', phase: 'done', startedAt: '2026-01-02T10:00:00.000Z', summary: 'S' })
    seedRun(t.garage, { id: 'r2', spaceId: b, question: 'Waiting question', phase: 'awaiting', startedAt: '2026-03-02T10:00:00.000Z', depth: 'quick' })
    seedRun(t.garage, { id: 'r3', spaceId: main, question: 'Home question', phase: 'failed', startedAt: '2026-02-02T10:00:00.000Z', depth: 'thorough' })
    seedRun(t.garage, { id: 'r4', spaceId: a, question: 'Stopped question', phase: 'stopped', startedAt: '2025-12-02T10:00:00.000Z' })
    await act(t, a, { name: 'folder', value: null })
    // All: each space (and Home) as a folder, this one first, then by its newest research.
    expect(((await items(t, a)) as Item[]).map((i) => `${i.label}: ${i.detail}`)).toEqual(['Alpha space: 2 runs · Jan 2', 'Beta space: 1 run · Mar 2', 'Home: 1 run · Feb 2'])
    // A search at All finds every space's runs, newest first, saying where each is.
    await act(t, a, { name: 'search', value: 'question' })
    const listed = (await items(t, a)) as Item[]
    expect(listed.map((i) => i.label)).toEqual(['Waiting question', 'Home question', 'Oldest question', 'Stopped question'])
    expect(listed[0]!.detail).toMatch(/^Plan waiting for you · Beta space · /)
    expect(listed[1]!.detail).toMatch(/^Failed · Home · /)
    expect(listed[2]!.detail).toMatch(/^Done · Alpha space · /)
    expect(listed[3]!.detail).toContain('2025')
    expect(listed.map((i) => i.action?.name)).toEqual(['open', 'open', 'read', 'open'])
    // The list comes from the index, which now has every run, without findings.
    const index = JSON.parse(readFileSync(join(t.garage, 'extensions', 'deep-research', 'index.json'), 'utf8')) as Record<string, object>
    expect(Object.keys(index).sort()).toEqual([`${a}/r1`, `${a}/r4`, `${b}/r2`, `${main}/r3`].sort())
    expect(JSON.stringify(index)).not.toContain('findings')
    await act(t, a, { name: 'folder', value: a })
    expect(((await items(t, a)) as Item[]).map((i) => i.label)).toEqual(['Oldest question', 'Stopped question'])
    expect(((await items(t, a)) as Item[])[0]!.detail).toMatch(/^Done · Jan 2/)
    await act(t, a, { name: 'folder', value: null })
    await act(t, a, { name: 'search', value: 'beta' })
    expect(((await items(t, a)) as Item[]).map((i) => i.label)).toEqual(['Waiting question'])
    await act(t, a, { name: 'search', value: 'nothing like it' })
    expect(await items(t, a)).toBe('No research matches.')
  })

  it('opens the chat a failed run is in, scrolled to its card, and closes the popup', async () => {
    const t = await core()
    const a = t.create('A')
    const b = t.create('B')
    seedRun(t.garage, { id: 'r1', spaceId: b, question: 'In B', phase: 'failed', startedAt: '2026-01-02T10:00:00.000Z' })
    t.host().note(b, 'Deep research: In B', { view: { id: 'run', key: 'r1' } })
    const entry = t.chat(b).entries.findLastIndex((e) => e.type === 'extension.note')
    await act(t, a, { name: 'folder', value: b })
    const [row] = (await items(t, a)) as Item[]
    expect(row!.action).toEqual({ name: 'open', value: { space: b, run: 'r1' } })
    await act(t, a, row!.action!)
    expect(t.messages).toContainEqual(expect.objectContaining({ type: 'extension.panel.close', chatId: a, panel: 'history' }))
    expect(t.messages).toContainEqual({ type: 'extension.chat.open', extension: 'deep-research', chatId: b, entry })
  })

  it('opens the worker a run is in, and its space once the worker is gone', async () => {
    const t = await core()
    const space = t.create('Space')
    t.hold.on = true
    const worker = t.host().createChat({ parentId: space, task: 'Look into it', name: 'Helper' }).id
    await until(() => t.chat(worker)?.status === 'running')
    seedRun(t.garage, { id: 'r1', spaceId: space, chatId: worker, question: 'From a worker', phase: 'researching', startedAt: '2026-01-02T10:00:00.000Z' })
    t.host().note(worker, 'Deep research: From a worker', { view: { id: 'run', key: 'r1' } })
    const entry = t.chat(worker).entries.findLastIndex((e) => e.type === 'extension.note')
    const [row] = (await items(t, space)) as Item[]
    expect(row!.detail).toMatch(/^Researching · Helper in Space · /)
    await act(t, space, row!.action!)
    expect(t.messages).toContainEqual({ type: 'extension.chat.open', extension: 'deep-research', chatId: worker, entry })
    t.hold.release?.()
    await until(() => !t.chats().some((c) => c.id === worker))
    await act(t, space, row!.action!)
    expect(t.messages.findLast((m) => m.type === 'extension.chat.open')).toEqual({ type: 'extension.chat.open', extension: 'deep-research', chatId: space })
  })

  it('drops runs from the list when they or their space are deleted', async () => {
    const t = await core()
    const a = t.create('A')
    seedRun(t.garage, { id: 'r1', spaceId: a, question: 'Gone soon', phase: 'done', startedAt: '2026-01-02T10:00:00.000Z' })
    expect(((await items(t, a)) as Item[]).map((i) => i.label)).toEqual(['Gone soon'])
    rmSync(join(t.garage, 'chats', a, 'deep-research', 'r1.json'))
    expect(await items(t, a)).toBe('No research in this space yet')
  })
})

describe('default depth', () => {
  const research = createDeepResearchExtension()
  const depth = research.settings!.find((s) => s.key === 'depth')!

  it('is Quick, with what deeper runs cost in its hint', () => {
    expect(depth.default).toBe('quick')
    expect(depth.hint).toMatch(/^Deeper runs use more of your plan's limits/)
    expect(research.settingsVersion).toBe(1)
  })

  it('keeps Standard for an install from before, saved or not, and leaves a saved depth and spaces alone', () => {
    const migrate = research.migrateSettings!
    expect(migrate({}, 0, {})).toEqual({ depth: 'standard' })
    expect(migrate({ askFirst: false }, 0, {})).toEqual({ askFirst: false, depth: 'standard' })
    expect(migrate({ depth: 'thorough' }, 0, {})).toEqual({ depth: 'thorough' })
    expect(migrate({}, 0, { spaceId: 's' })).toEqual({})
    expect(migrate({}, 1, {})).toEqual({})
  })
})
