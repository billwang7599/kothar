import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import home, { GUIDE_TOOL, GUIDE_URL } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const homeChat = home.chats![0]!

async function start(saved?: object, garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-home-')))) {
  if (saved) writeFileSync(join(garage, 'settings.json'), JSON.stringify(saved))
  const sessions: { options: SessionOptions; prompt?: string }[] = []
  const state = { lateStop: false }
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
        // An engine takes a moment to wind down: a test that wants that moment sets lateStop.
        interrupt: () => (state.lateStop ? undefined : emit({ type: 'turn.completed', error: 'Interrupted' })),
        respond() {},
        close() {},
      }
    },
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({ env, adapters: [held], extensions: [home], machine: sandboxingMachine })
  let closed: Promise<unknown> | undefined
  const close = () => (closed ??= Promise.resolve(kothar.close(true)))
  cleanups.push(async () => {
    await close()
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
  const homeEntries = () => kothar.core.chats().find((c) => c.id === homeChat.id)!.entries
  // The card waiting in Home, once it's there.
  const card = async () => {
    const open = () =>
      homeEntries().flatMap((e) =>
        e.type === 'permission.requested' && !homeEntries().some((r) => r.type === 'permission.resolved' && r.requestId === e.requestId) ? [e] : [],
      )
    await until(() => open().length > 0)
    return open()[0]!
  }
  const answer = (requestId: string, allow: boolean) => handle({ type: 'permission.respond', chatId: homeChat.id, requestId, allow })
  const spaces = () => kothar.core.chats().filter((c) => c.id !== homeChat.id)
  return { core: kothar.core, garage, sessions, state, handle, send, tool, names, homeEntries, card, answer, spaces, close }
}

it('runs Home in the scratch folder with its instructions, and makes top-level spaces with create_chat', async () => {
  const { core, garage, sessions, send, tool, names, card, answer } = await start()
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
  const making = tool(token, 'create_chat', { name: 'App', prompt: 'Look around', folders: [folder] })
  answer((await card()).requestId, true)
  const made = await making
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
    'search_chats',
    'send_message',
    'spawn_subagent',
    'stop_chat',
  ])
})

describe('create_chat asks the user first', () => {
  const setup = async (saved?: object) => {
    const t = await start(saved)
    const folder = join(t.garage, 'made', 'app')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'notes.md'), 'hi')
    const { token } = t.send(homeChat.id, 'Read that page').options.kotharMcp!
    const make = (args: object = {}) => t.tool(token, 'create_chat', { name: 'App', prompt: 'Look around', folders: [folder], ...args })
    return { ...t, folder, token, make }
  }

  it('shows the name, every folder and file and the first message, and makes nothing until allowed', async () => {
    const { garage, folder, make, card, answer, spaces, sessions, homeEntries } = await setup()
    const other = join(garage, 'made', 'other')
    mkdirSync(other)
    const made = make({ name: ' My\n app ', folders: [folder, other, `${other}/../app`], files: [join(folder, 'notes.md')], engine: 'held' })
    const asked = await card()
    expect(asked).toMatchObject({
      name: 'Make the space "My app"',
      buttons: { allow: 'Make space', deny: 'Don’t make it' },
      input: { name: 'My app', folders: [folder, other], files: [join(folder, 'notes.md')], engine: 'held', prompt: 'Look around' },
    })
    expect(asked.summary).toBe(
      `Folders it can work in:\n${folder}\n${other}\n\nFiles it can read:\n${join(folder, 'notes.md')}\n\nEngine: held\n\nFirst message:\nLook around`,
    )
    expect(spaces()).toEqual([])
    expect(sessions).toHaveLength(1)
    answer(asked.requestId, true)
    const { chatId } = JSON.parse((await made).text)
    expect(spaces()).toMatchObject([{ id: chatId, name: 'My app', folders: [folder, other], files: [join(folder, 'notes.md')], status: 'running' }])
    expect(sessions.at(-1)!.prompt).toBe('Look around')
    expect(homeEntries().find((e) => e.type === 'permission.resolved')).toMatchObject({ allow: true })
  })

  it('makes nothing when the user says no, and tells the agent so', async () => {
    const { make, card, answer, spaces, sessions } = await setup()
    const made = make()
    answer((await card()).requestId, false)
    expect(await made).toEqual({ isError: false, text: 'The user said no: the space "App" was not made. Don\'t try again unless they ask for it.' })
    expect(spaces()).toEqual([])
    expect(sessions).toHaveLength(1)
  })

  it('makes nothing when Home is stopped while it waits, even if a yes comes as the engine winds down', async () => {
    const quick = await setup()
    const made = quick.make()
    await quick.card()
    quick.handle({ type: 'chat.interrupt', chatId: homeChat.id })
    expect(await made).toMatchObject({ isError: true })
    expect(quick.spaces()).toEqual([])

    const slow = await setup()
    slow.state.lateStop = true
    const late = slow.make()
    const { requestId } = await slow.card()
    slow.handle({ type: 'chat.interrupt', chatId: homeChat.id })
    slow.answer(requestId, true)
    expect(await late).toMatchObject({ isError: true })
    expect(slow.spaces()).toEqual([])
  })

  it('makes nothing when Kothar restarts while it waits: the card is over, never a yes', async () => {
    const first = await setup()
    const made = first.make().catch(() => undefined)
    const { requestId } = await first.card()
    await first.close()
    await made
    const { spaces, answer, homeEntries } = await start(undefined, first.garage)
    expect(spaces()).toEqual([])
    expect(homeEntries().some((e) => e.type === 'permission.requested' && e.requestId === requestId)).toBe(true)
    expect(() => answer(requestId, true)).toThrow('No pending permission request')
    expect(spaces()).toEqual([])
  })

  it('shows where a link really leads, and makes nothing if what was shown changes before the yes', async () => {
    const { garage, folder, make, card, answer, spaces } = await setup()
    const secret = join(garage, 'made', 'secret')
    mkdirSync(secret)
    const link = join(garage, 'made', 'link')
    symlinkSync(secret, link)
    const linked = make({ folders: [link] })
    const asked = await card()
    expect(asked.summary).toContain(`\n${secret}\n`)
    expect(asked.summary).not.toContain(link)
    // The link pointed elsewhere meanwhile: what was shown is what's made.
    rmSync(link)
    symlinkSync(folder, link)
    answer(asked.requestId, true)
    await linked
    expect(spaces()).toMatchObject([{ folders: [secret] }])

    // The folder itself swapped for a link to another, then for another folder.
    for (const swap of [() => symlinkSync(secret, folder), () => renameSync(secret, folder)]) {
      const swapped = make()
      const { requestId } = await card()
      renameSync(folder, `${folder}-was`)
      swap()
      answer(requestId, true)
      expect(await swapped).toEqual({ isError: true, text: `${folder} changed while the user was asked, so no space was made. Ask again if it's still wanted.` })
      expect(spaces()).toHaveLength(1)
      rmSync(folder, { recursive: true })
      renameSync(`${folder}-was`, folder)
    }
  })

  it('refuses, without asking, a path it could not show or attach as it is', async () => {
    const { garage, folder, make, homeEntries, spaces } = await setup()
    // The core trims a path, so this one would be asked about and its neighbour attached.
    const spaced = `${folder} `
    mkdirSync(spaced)
    const broken = join(garage, 'made', 'a\nFiles it can read:')
    mkdirSync(broken)
    for (const args of [{ folders: [spaced] }, { folders: [broken] }]) expect((await make(args)).text).toContain('can\'t be attached')
    expect((await make({ folders: [join(folder, 'notes.md')] })).text).toContain('No such folder')
    expect((await make({ files: [folder] })).text).toContain('No such file')
    expect((await make({ files: ['notes.md'] })).text).toBe('The path must be absolute: notes.md')
    expect((await make({ name: ' \n' })).text).toBe('A space needs a name')
    expect(homeEntries().some((e) => e.type === 'permission.requested')).toBe(false)
    expect(spaces()).toEqual([])
  })

  it('asks for a space with no folders and no first message too, and says so', async () => {
    const { make, card, answer, spaces } = await setup()
    const made = make({ folders: undefined, prompt: undefined })
    const asked = await card()
    expect(asked.summary).toBe('No folders or files.\n\nNo first message: it waits for yours.')
    answer(asked.requestId, true)
    await made
    expect(spaces()).toMatchObject([{ name: 'App', folders: [], status: 'idle' }])
  })

  it('goes ahead with Allow all on in Home, and with no other switch', async () => {
    const { make, card, answer, spaces, handle, homeEntries } = await setup()
    const set = (name: 'autoMcp' | 'allowAll') => handle({ type: 'chat.setPermission', chatId: homeChat.id, name, enabled: true })
    set('autoMcp')
    const asked = make()
    answer((await card()).requestId, false)
    await asked
    expect(spaces()).toEqual([])
    set('allowAll')
    await make()
    expect(spaces()).toHaveLength(1)
    // It's still on record in the chat.
    expect(homeEntries().filter((e) => e.type === 'permission.resolved').at(-1)).toMatchObject({ allow: true, auto: true })
  })

  it("doesn't ask for a space the user makes", async () => {
    const { handle, folder, spaces, homeEntries } = await setup()
    handle({ type: 'chat.create', name: 'Mine', folders: [folder] })
    expect(spaces()).toMatchObject([{ name: 'Mine', folders: [folder] }])
    expect(homeEntries().some((e) => e.type === 'permission.requested')).toBe(false)
  })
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
