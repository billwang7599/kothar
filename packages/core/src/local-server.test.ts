// The local server a user adds, end to end: a real HTTP server on this computer standing in for Ollama, the core's own curl
// reading it, and the fake engine chatting with it.
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { headlessMachine } from './machine.ts'
import { isSecret } from './read-only.ts'
import { secretPathsOf } from './secret-names.ts'
import type { Adapter, ClientMessage, CoreMessage, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// Ollama, as far as Kothar and an engine see it. wants: the key it takes; without one, anyone may ask.
async function fakeOllama({ wants, reply = 'Hello from your own computer' }: { wants?: string; reply?: string } = {}) {
  const asked: { path: string; key?: string; body: any }[] = []
  let hold: Promise<void> | undefined
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const key = req.headers.authorization?.replace('Bearer ', '')
    const body = text ? JSON.parse(text) : undefined
    asked.push({ path: req.url!, ...(key && { key }), body })
    await hold
    const send = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    if (wants && key !== wants) return send(401, { error: 'unauthorized' })
    if (req.url === '/api/tags') return send(200, { models: [{ name: 'qwen3:8b' }, { name: 'gemma:2b' }] })
    if (req.url === '/api/show') return send(200, { capabilities: ['completion', ...(body.model === 'qwen3:8b' ? ['tools'] : [])], model_info: { 'q.context_length': 131_072 } })
    if (req.url === '/api/ps') return send(200, { models: [{ name: 'qwen3:8b', context_length: 4096 }] })
    if (req.url === '/v1/chat/completions') return send(200, { choices: [{ message: { role: 'assistant', content: reply } }] })
    send(404, {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const stop = () => new Promise<void>((resolve) => (server.close(() => resolve()), server.closeAllConnections()))
  cleanups.push(stop)
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    stop,
    // Holds every answer until the returned function is called, to see a check while it runs.
    hold() {
      let release = () => {}
      hold = new Promise((resolve) => (release = resolve))
      return () => {
        hold = undefined
        release()
      }
    },
  }
}

// An engine that runs local models the way OpenCode does: with the server's address and the key from its file.
function localEngine(sessions: SessionOptions[]): Adapter {
  const fake = createFakeAdapter([], 0)
  return {
    ...fake,
    localModels: { modelId: (id) => `local/${id}` },
    accounts: { status: async () => ({ signedIn: false }), logout: async () => {} },
    start(_machine, options, emit) {
      sessions.push(options)
      const local = options.localModels!
      const key = local.keyFile && readFileSync(local.keyFile, 'utf8')
      const ask = async (text: string) => {
        emit({ type: 'turn.started' })
        const answer = await fetch(`${local.url}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) },
          body: JSON.stringify({ model: options.model!.replace('local/', ''), messages: [{ role: 'user', content: text }] }),
        })
        const { choices } = (await answer.json()) as any
        emit({ type: 'text.completed', text: choices[0].message.content })
        emit({ type: 'turn.completed' })
      }
      return { prompt: (text) => void ask(text), interrupt() {}, respond() {}, close() {} }
    },
  }
}

async function start(garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-local-server-'))), machine = sandboxingMachine) {
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const sessions: SessionOptions[] = []
  const heard: CoreMessage[] = []
  const core = openCore({ garage, adapters: [localEngine(sessions)], defaultEngine: 'fake', machine })
  cleanups.push(() => core.close(true))
  core.onMessage((message) => heard.push(message))
  const send = (message: ClientMessage) => core.handle(message, () => {})
  send({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  send({ type: 'workFolder.set', path: join(garage, 'work') })
  await core.refreshEngines()
  const local = () => core.accounts().find((a) => a.engine === 'fake')!.local!
  const done = () => until(() => !local().checking)
  return { garage, core, sessions, heard, send, local, done, dir: join(garage, 'accounts', 'fake') }
}
const keysIn = (dir: string) => readdirSync(dir).filter((name) => name.startsWith('local-key-'))

it('runs a chat on a local model: added in Settings, picked, and answered by that server with its key', async () => {
  const server = await fakeOllama({ wants: 'sk-very-secret' })
  const t = await start()
  // Nothing is asked of any server until the user saves one.
  expect(t.local()).toEqual({ models: [] })
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url })
  await t.done()
  expect(t.local()).toMatchObject({ url: server.url, models: [], needsKey: true, error: expect.stringContaining('wants a key') })
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url, apiKey: ' sk-very-secret ' })
  await t.done()
  expect(t.local()).toEqual({
    url: server.url,
    saved: true,
    ollama: true,
    models: ['qwen3:8b'],
    noTools: ['gemma:2b'],
    key: true,
    short: { model: 'qwen3:8b', tokens: 4096 },
  })
  // In the picker, and the engine can run though no account is signed in.
  const engine = t.core.engines()[0]!
  expect(engine).toMatchObject({ signedIn: true, localModels: true })
  expect(engine.models).toContainEqual({ id: 'local/qwen3:8b', label: 'qwen3:8b', thinking: [] })
  expect(engine.models!.some((m) => m.id.includes('gemma'))).toBe(false)

  t.send({ type: 'chat.create', name: 'Space' })
  const { id } = t.core.chats()[0]!
  t.send({ type: 'chat.setModel', chatId: id, engine: 'fake', model: 'local/qwen3:8b' })
  t.send({ type: 'chat.send', chatId: id, text: 'Say hello' })
  await until(() => JSON.stringify(t.core.chats().find((c) => c.id === id)).includes('Hello from your own computer'))
  const chatted = server.asked.at(-1)!
  expect(chatted).toMatchObject({ path: '/v1/chat/completions', key: 'sk-very-secret', body: { model: 'qwen3:8b' } })
  expect(chatted.body.messages[0].content).toContain('Say hello')

  // The key is in its own file, only the user's to read and one agents ask before reading; never in what the window or
  // the engine's options hold, nor beside the address.
  const [key] = keysIn(t.dir)
  expect(statSync(join(t.dir, key!)).mode & 0o777).toBe(0o600)
  expect(isSecret(join(t.dir, key!), { cwd: '/', home: '/nobody', secrets: secretPathsOf('/nobody', t.garage) })).toBe(true)
  expect(readFileSync(join(t.dir, 'local-models.json'), 'utf8')).not.toContain('sk-very-secret')
  expect(JSON.stringify([t.heard, t.sessions, t.core.chats()])).not.toContain('sk-very-secret')
})

it('is added on a server too, where no one is at a browser', async () => {
  const server = await fakeOllama()
  const t = await start(undefined, headlessMachine(sandboxingMachine))
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url })
  await t.done()
  expect(t.local()).toMatchObject({ saved: true, models: ['qwen3:8b'] })
})

it('opens again with what was saved, asking the server nothing', async () => {
  const server = await fakeOllama()
  const t = await start()
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url })
  await t.done()
  const calls = server.asked.length
  await t.core.close(true)
  const again = await start(t.garage)
  expect(again.local()).toMatchObject({ url: server.url, saved: true, models: ['qwen3:8b'] })
  expect(again.core.engines()[0]!.models!.some((m) => m.id === 'local/qwen3:8b')).toBe(true)
  expect(server.asked.length).toBe(calls)
})

it('sends a saved key to its own address only, and drops it with the server', async () => {
  const first = await fakeOllama({ wants: 'one' })
  const other = await fakeOllama()
  const t = await start()
  t.send({ type: 'localModels.save', engine: 'fake', url: first.url, apiKey: 'one' })
  await t.done()
  const [key] = keysIn(t.dir)
  // Check again: the same address, no key typed.
  t.send({ type: 'localModels.save', engine: 'fake', url: first.url })
  await t.done()
  expect(t.local()).toMatchObject({ saved: true, key: true })
  expect(keysIn(t.dir)).toEqual([key])
  t.send({ type: 'localModels.save', engine: 'fake', url: other.url })
  await t.done()
  expect(other.asked.length).toBeGreaterThan(0)
  expect(other.asked.some((a) => a.key)).toBe(false)
  expect(t.local()).not.toHaveProperty('key')
  expect(keysIn(t.dir)).toEqual([])

  t.send({ type: 'localModels.save', engine: 'fake', url: first.url, apiKey: 'one' })
  await t.done()
  t.send({ type: 'localModels.remove', engine: 'fake' })
  expect(t.local()).toEqual({ models: [] })
  expect(keysIn(t.dir)).toEqual([])
  expect(existsSync(join(t.dir, 'local-models.json'))).toBe(false)
  expect(t.core.engines()[0]!.models!.some((m) => m.id.startsWith('local/'))).toBe(false)
})

it('keeps what was saved, and its models, when a later check fails', async () => {
  const server = await fakeOllama()
  const t = await start()
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url })
  await t.done()
  await server.stop()
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url })
  await t.done()
  expect(t.local()).toMatchObject({ saved: true, models: ['qwen3:8b'], error: expect.stringMatching(/^Can't reach the server at 127\.0\.0\.1:\d+\. Is it running\?$/) })
  t.send({ type: 'localModels.save', engine: 'fake', url: 'http://me:pw@box' })
  expect(t.local()).toMatchObject({ url: server.url, error: expect.stringContaining('Leave keys and passwords out') })
})

it('drops a check the user removed or replaced before it was done', async () => {
  const server = await fakeOllama()
  const t = await start()
  const release = server.hold()
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url })
  expect(t.local()).toEqual({ url: server.url, models: [], checking: true })
  await until(() => server.asked.length === 1)
  t.send({ type: 'localModels.remove', engine: 'fake' })
  t.send({ type: 'localModels.save', engine: 'fake', url: 'no good' })
  release()
  await until(() => server.asked.some((a) => a.path === '/api/ps'))
  await t.core.refreshEngines()
  expect(t.local()).toEqual({ url: 'no good', models: [], error: 'A server address has no spaces' })
  expect(existsSync(join(t.dir, 'local-models.json'))).toBe(false)
})

it('moves a damaged file aside and says to add the server again', async () => {
  const server = await fakeOllama()
  const t = await start()
  t.send({ type: 'localModels.save', engine: 'fake', url: server.url })
  await t.done()
  await t.core.close(true)
  writeFileSync(join(t.dir, 'local-models.json'), '{"url":')
  const again = await start(t.garage)
  expect(again.local()).toEqual({ models: [], error: "Kothar couldn't read the saved server. Add it again." })
  expect(readdirSync(t.dir).some((name) => name.startsWith('local-models.json.damaged-'))).toBe(true)
})
