import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import home, { GUIDE_TOOL, GUIDE_URL } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const homeChat = home.chats![0]!

async function start(saved?: object) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-home-')))
  if (saved) writeFileSync(join(garage, 'settings.json'), JSON.stringify(saved))
  const sessions: { options: SessionOptions; prompt?: string }[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, options, emit) {
      const session: (typeof sessions)[number] = { options }
      sessions.push(session)
      return {
        prompt(text) {
          session.prompt = text
          emit({ type: 'turn.started' })
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({ env, adapters: [held], extensions: [home], machine: sandboxingMachine })
  cleanups.push(async () => {
    await kothar.close(true)
    rmSync(garage, { recursive: true, force: true })
  })
  const handle = (message: Parameters<typeof kothar.core.handle>[0]) => kothar.core.handle(message, () => {})
  const send = (chatId: string, text: string) => {
    handle({ type: 'chat.send', chatId, text })
    return sessions.at(-1)!
  }
  const rpc = async (token: string, method: string, params: object) => {
    const response = await fetch(`http://127.0.0.1:${kothar.port}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return (await response.json()).result
  }
  const tool = async (token: string, name: string, args: object = {}) => {
    const result = await rpc(token, 'tools/call', { name, arguments: args })
    return { isError: result.isError === true, text: result.content[0].text as string }
  }
  const names = async (token: string) =>
    (await rpc(token, 'tools/list', {})).tools.map((t: { name: string }) => t.name).sort()
  return { core: kothar.core, garage, sessions, handle, send, tool, names }
}

it('runs Home in the scratch folder with its instructions, and makes top-level spaces with create_chat', async () => {
  const { core, garage, sessions, send, tool, names } = await start()
  expect(core.chats().map((c) => c.id)).toEqual([homeChat.id])
  const session = send(homeChat.id, 'Set up the app')
  expect(session.options.cwd).toBe(join(garage, 'work', 'home'))
  expect(session.options.instructions.startsWith(homeChat.instructions)).toBe(true)
  const token = session.options.kotharMcp!.token
  expect(await names(token)).toEqual([
    'ask_user',
    'create_chat',
    'forget',
    'kothar_guide',
    'list_chats',
    'read_chat',
    'search_chats',
    'send_message',
    'spawn_subagent',
    'spawn_worker',
    'stop_chat',
  ])

  expect(await tool(token, 'create_chat', { name: 'Bad', folders: ['relative/dir'] })).toEqual({
    isError: true,
    text: 'The path must be absolute: relative/dir',
  })
  const folder = join(garage, 'made', 'app')
  expect(await tool(token, 'create_chat', { name: 'App', folders: [folder] })).toEqual({
    isError: true,
    text: `No such folder: ${folder}; create_chat attaches existing folders only`,
  })
  expect(existsSync(join(garage, 'made'))).toBe(false)
  expect(core.chats()).toHaveLength(1)
  mkdirSync(folder, { recursive: true })
  const made = await tool(token, 'create_chat', { name: 'App', prompt: 'Look around', folders: [folder] })
  const { chatId } = JSON.parse(made.text)
  const space = core.chats().find((c) => c.id === chatId)
  expect(space).toMatchObject({ name: 'App', folders: [realpathSync(folder)], status: 'running' })
  expect(space).not.toHaveProperty('parentId')
  const options = { cwd: join(garage, 'work', chatId), extraDirs: [realpathSync(folder)] }
  expect(sessions.at(-1)).toMatchObject({ prompt: 'Look around', options })
  expect(JSON.parse((await tool(token, 'list_chats')).text).map((c: { id: string }) => c.id)).toEqual([chatId])
  expect(await names(sessions.at(-1)!.options.kotharMcp!.token)).toEqual([
    'ask_user',
    'forget',
    'list_chats',
    'read_chat',
    'review_subagent',
    'review_worker',
    'search_chats',
    'send_message',
    'spawn_subagent',
    'spawn_worker',
    'stop_chat',
  ])
})

it('is always on: a saved switch from when Home could be turned off is dropped, and it can\'t be turned off', async () => {
  const { core, garage, handle } = await start({ extensions: { home: { enabled: false } } })
  expect(core.chats().map((c) => c.id)).toEqual([homeChat.id])
  expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).extensions?.home?.enabled).toBeUndefined()
  const info = core.extensions().find((e) => e.id === home.id)!
  expect(info).toMatchObject({ enabled: true, alwaysOn: true, ownsChat: true })
  expect(() => handle({ type: 'extension.setEnabled', extensionId: home.id, enabled: false })).toThrow(
    "Home is part of Kothar and can't be turned off",
  )
  handle({ type: 'extension.setEnabled', extensionId: home.id, enabled: true })
  expect(core.chats().map((c) => c.id)).toEqual([homeChat.id])
})

it('keeps Home\'s role editable, and sends the edit', async () => {
  const { core, handle, send } = await start()
  expect(core.extensions().find((e) => e.id === home.id)!.prompts).toContainEqual(
    expect.objectContaining({ id: 'role', label: 'Home’s role', where: 'instructions' }),
  )
  handle({ type: 'extension.prompt.set', extensionId: home.id, promptId: 'role', text: 'You are terse.' })
  const session = send(homeChat.id, 'Hi')
  expect(session.options.instructions.startsWith('You are terse.')).toBe(true)
})

it('is Kothar\'s help: told to read the guide that ships with Kothar, which only Home can read', async () => {
  const { send, tool } = await start()
  const session = send(homeChat.id, 'How do I use Kothar?')
  expect(session.options.instructions).toContain(`read the guide with the kothar ${GUIDE_TOOL} tool`)
  const token = session.options.kotharMcp!.token
  const guide = readFileSync(GUIDE_URL, 'utf8')
  expect(await tool(token, GUIDE_TOOL)).toEqual({ isError: false, text: guide })
  // The guide covers each part of Kothar a new user asks about.
  for (const part of ['## Home', '## Spaces', '## Memory', '## Engines and accounts', '## Extensions and the Marketplace', '## Plans', '## Subagents', '## Key shortcuts']) {
    expect(guide).toContain(part)
  }
  expect(guide).toContain('Part of Kothar, always on: Home')
  // A space's agents don't get the tool (see the first test's list for a space).
})

it("names every extension that comes with Kothar in the guide's Extensions section, so the guide keeps up", async () => {
  const guide = readFileSync(GUIDE_URL, 'utf8')
  const section = guide.slice(guide.indexOf('## Extensions and the Marketplace'), guide.indexOf('## Plans'))
  const root = new URL('../', import.meta.url)
  const builtIn = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(new URL(`./${d.name}/index.ts`, root)))
  expect(builtIn.length).toBeGreaterThan(5)
  for (const dir of builtIn) {
    const extension = (await import(/* @vite-ignore */ new URL(`./${dir.name}/index.ts`, root).href)).default as { name: string }
    expect(section, extension.name).toContain(extension.name)
  }
})
