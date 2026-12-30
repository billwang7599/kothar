// What a space hears about a message it sent another: whether it went or waits, and its answer exactly once, also when
// the other space's messages were undone before a restart, or it was deleted right after it answered.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter } from './shared.ts'
import { UNANSWERED } from './space-messages.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-space-replies-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function gitRepo() {
  const repo = join(tempDir(), 'app')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args])
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), 'committed\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  return repo
}

// A running turn, held open until the test ends it as its agent.
type Turn = { token: string; emit: (event: EngineEvent) => void }

/** Kothar with an engine whose turns the test plays. existing: the main folder of one that quit, to start it again. */
async function start(existing?: string) {
  const garage = existing ?? tempDir()
  if (!existing) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, gitMode: 'worktree' }))
  const turns = new Map<string, Turn[]>()
  const turnsOf = (id: string) => turns.get(id) ?? []
  const adapter: Adapter = {
    ...createFakeAdapter([], 0, { kotharMcp: true }),
    start: (_machine, options, emit) => ({
      prompt() {
        // Turns here start one at a time: this is the running chat whose last turn isn't running.
        const { id } = core.chats().find((c) => c.status === 'running' && !open.has(c.id))!
        open.add(id)
        turns.set(id, [...turnsOf(id), { token: options.kotharMcp!.token, emit }])
        emit({ type: 'turn.started' })
      },
      interrupt() {},
      respond() {},
      close() {},
    }),
  }
  const open = new Set<string>()
  const core: Core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine })
  cleanups.push(() => core.close(true))
  const http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections())))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const serve = core.serveMcp(url)
  http.on('request', (request, response) => void serve(request, response))

  const window = () => {}
  const handle = (message: Parameters<Core['handle']>[0]) => core.handle(message, window)
  if (!existing) {
    handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
  }
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const space = (name: string, folders: string[] = []) => {
    handle({ type: 'chat.create', name, folders })
    return core.chats().find((c) => c.name === name)!.id
  }
  const started = (id: string, count: number) => until(() => turnsOf(id).length === count)
  const userSends = async (id: string, text: string) => {
    const count = turnsOf(id).length + 1
    handle({ type: 'chat.send', chatId: id, text })
    await started(id, count)
  }
  /** Ends the running turn of chat id, without waiting for what follows. */
  const ends = (id: string, text: string, error?: string) => {
    const { emit } = turnsOf(id).at(-1)!
    open.delete(id)
    emit({ type: 'text.completed', text })
    emit({ type: 'turn.completed', ...(error && { error }) })
  }
  /** What send_message tells the agent of chat from, whose turn is running. */
  const message = async (from: string, to: string, text: string) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${turnsOf(from).at(-1)!.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { chatId: to, text } } }),
    })
    return JSON.parse((await response.json()).result.content[0].text) as { delivered: string }
  }
  /** Every answer chat id got from another space, in its log or still in its queue. */
  const answers = (id: string) => [
    ...chat(id)!.entries.flatMap((e) => (e.type === 'worker.report' && e.space?.reply ? [{ text: e.text, error: e.error }] : [])),
    ...chat(id)!.queue.flatMap((q) => (q.report?.space?.reply ? [{ text: q.text, error: q.report.error }] : [])),
  ]
  const online = (on: boolean) => handle({ type: 'connectivity.report', online: on })
  return { core, garage, handle, chat, space, turnsOf, started, userSends, ends, message, answers, online }
}
type Kothar = Awaited<ReturnType<typeof start>>

describe('what send_message says', () => {
  it('is queued for an idle space while offline, and sent once back online', async () => {
    const t = await start()
    const [a, b] = [t.space('Storefront'), t.space('Payments')]
    await t.userSends(a, 'Ask Payments')
    t.online(false)
    expect((await t.message(a, b, 'Webhook port?')).delivered).toBe('queued')
    expect(t.chat(b)!.queue).toHaveLength(1)
    t.online(true)
    await t.started(b, 1)
    t.ends(b, '4318')
    await until(() => t.chat(b)!.status === 'idle')
    expect((await t.message(a, b, 'And the host?')).delivered).toBe('sent')
  })
})

describe("a space's answer", () => {
  /** A asks B in a turn of its own, and hears the answer in another. */
  async function asks(t: Kothar, a: string, b: string, question: string, answer: string) {
    await t.userSends(a, `Ask: ${question}`)
    const [asking, answering] = [t.turnsOf(a).length, t.turnsOf(b).length]
    await t.message(a, b, question)
    t.ends(a, 'Asked.')
    await t.started(b, answering + 1)
    t.ends(b, answer)
    await t.started(a, asking + 1)
    t.ends(a, `It says ${answer}`)
  }

  it("isn't handed over again after a restart when the messages after it were undone", async () => {
    const t = await start()
    const [a, b] = [t.space('Storefront'), t.space('Payments')]
    await asks(t, a, b, 'port?', '4318')
    await t.userSends(b, 'my own message')
    t.ends(b, 'Noted.')
    await asks(t, a, b, 'host?', 'localhost')
    t.handle({ type: 'chat.undoMessage', chatId: b, entry: t.chat(b)!.entries.findIndex((e) => e.type === 'user.message') })
    await t.core.close()

    const again = await start(t.garage)
    expect(again.chat(a)!.queue.map((q) => q.text)).toEqual([])
    expect(again.answers(a).map((r) => r.text)).toEqual(['4318', 'localhost'])
  })

  /** B, in a worktree of its own, ran a command for A's question: its changes take a git status once it ends. */
  async function answering() {
    const t = await start()
    const [a, b] = [t.space('Storefront'), t.space('Payments', [gitRepo()])]
    await t.userSends(a, 'Ask Payments')
    await t.message(a, b, 'Webhook port?')
    await t.started(b, 1)
    const { emit } = t.turnsOf(b)[0]!
    emit({ type: 'tool.started', toolId: 'sh', name: 'Bash', kind: 'shell', summary: 'ls', input: { command: 'ls' } })
    emit({ type: 'tool.completed', toolId: 'sh', output: 'README.md', isError: false })
    return { ...t, a, b }
  }
  // What B's turn still had to do is over once A, whose turn ends now, has run everything that came for it.
  const settled = async (t: Awaited<ReturnType<typeof answering>>) => {
    t.ends(t.a, 'Asked.')
    await t.started(t.a, 2)
    t.ends(t.a, 'Thanks.')
    await t.core.close()
  }

  it('reaches the asking space, once, when the space is deleted as its changes are still summed up', async () => {
    const t = await answering()
    t.ends(t.b, '4318')
    t.handle({ type: 'chat.delete', chatId: t.b })
    expect(t.chat(t.b)).toBeUndefined()
    expect(t.answers(t.a)).toEqual([{ text: '4318', error: undefined }])
    await settled(t)
    expect(t.answers(t.a)).toHaveLength(1)
  })

  it('says why the turn ended early when that space is deleted then', async () => {
    const t = await answering()
    t.ends(t.b, 'The port is', 'boom')
    t.handle({ type: 'chat.delete', chatId: t.b })
    expect(t.answers(t.a)).toEqual([{ text: 'The port is', error: 'boom' }])
  })

  it('comes before the word that a question still in its queue gets none', async () => {
    const t = await answering()
    await t.message(t.a, t.b, 'And the host?')
    t.ends(t.b, '4318')
    t.handle({ type: 'chat.delete', chatId: t.b })
    expect(t.answers(t.a)).toEqual([{ text: '4318', error: undefined }, { text: '', error: UNANSWERED.deleted }])
  })

  it("isn't sent again when the space is deleted after its changes were summed up", async () => {
    const t = await answering()
    t.ends(t.b, '4318')
    await until(() => t.answers(t.a).length === 1)
    t.handle({ type: 'chat.delete', chatId: t.b })
    expect(t.answers(t.a)).toHaveLength(1)
  })
})
