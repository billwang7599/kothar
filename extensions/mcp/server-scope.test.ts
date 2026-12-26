// Which servers a chat gets, as a table: what's saved on the left, who gets the server on the right. Read through the
// extension itself (what it offers each chat), so it holds whatever module decides.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatDetail, ChatSummary, ExtensionContext } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createMcpExtension } from './index.ts'
import { CHAT_OFF_FILE } from './server-scope.ts'
import { openStore, type ServerConfig } from './store.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

// Two spaces, each a lead chat; Game's lead has a subagent, which has one of its own, which has one too. Lost is a chat
// Kothar can't place in a space, with a subagent.
const PARENTS = { game: undefined, sub: 'game', subsub: 'sub', deep: 'subsub', site: undefined, lost: undefined, lostSub: 'lost' } as const
type Who = keyof typeof PARENTS
const SPACES: Partial<Record<Who, Who>> = { game: 'game', sub: 'game', subsub: 'game', deep: 'game', site: 'site' }
const WHO = Object.keys(PARENTS) as Who[]
const chat = (id: Who) => ({ id, name: id, ...(PARENTS[id] && { parentId: PARENTS[id] }) }) as unknown as ChatSummary & ChatDetail

const server = (change: Partial<ServerConfig> = {}): ServerConfig => ({
  id: 'files',
  name: 'Files',
  enabled: true,
  transport: 'stdio',
  command: 'files-mcp',
  args: [],
  approval: 'ask',
  spaces: 'all',
  addedAt: '2026-12-25T00:00:00.000Z',
  ...change,
})

// Kothar as the extension sees it, over a throwaway folder, with what's switched off in each chat's own file.
function kothar(servers: ServerConfig[], off: Partial<Record<Who, string[] | string>> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-mcp-scope-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'mcp'))
  for (const one of servers) store.put(one)
  const files = new Map<string, string>()
  for (const [id, saved] of Object.entries(off)) files.set(id, typeof saved === 'string' ? saved : JSON.stringify(saved))
  mkdirSync(join(dir, 'mcp'), { recursive: true })
  const host = {
    home: dir,
    storage: { dir: join(dir, 'mcp') },
    now: () => new Date('2026-12-25T00:00:00.000Z'),
    refresh: () => {},
    activity: () => {},
    chats: () => WHO.map(chat),
    space: (id: Who) => {
      if (!SPACES[id]) throw new Error(`${id} is in no space`)
      return { id: SPACES[id] }
    },
    chatStorage: (id: string) => ({ read: () => files.get(id), write: (_file: string, text: string) => void files.set(id, text) }),
  }
  const context = { host, values: {} } as unknown as ExtensionContext
  const mcp = createMcpExtension({ shell: '' })
  // The servers a chat gets: none has listed its tools here, so all of them are pending.
  const serversOf = (id: Who) => mcp.toolsPending!(chat(id), context) as string[]
  const panel = mcp.panels![0]!
  return {
    store,
    context,
    mcp,
    panel,
    serversOf,
    getting: () => WHO.filter((id) => serversOf(id).includes('Files')),
    off: (id: Who) => JSON.parse(files.get(id) ?? '[]') as string[],
    click: (id: Who, on: boolean) => panel.onAction!({ name: on ? 'on' : 'off', value: 'files' }, chat(id), context),
  }
}

const EVERYONE: Who[] = [...WHO]
const GAME: Who[] = ['game', 'sub', 'subsub', 'deep']

const RULES: [what: string, saved: Partial<ServerConfig>, off: Partial<Record<Who, string[] | string>>, getting: Who[]][] = [
  ['on in every space: everyone, even a chat in no space', {}, {}, EVERYONE],
  ['off in Settings: nobody', { enabled: false }, {}, []],
  ['off in Settings, though a space is listed: nobody', { enabled: false, spaces: ['game'] }, {}, []],
  ['off unless a space turns it on, and none did: nobody', { spaces: [] }, {}, []],
  ['on in one space: its lead and every subagent below', { spaces: ['game'] }, {}, GAME],
  ['on in a list of spaces: each of them', { spaces: ['game', 'site'] }, {}, [...GAME, 'site']],
  ['on only in a space that’s gone: nobody', { spaces: ['gone'] }, {}, []],
  ['a subagent’s own id in the list isn’t a space', { spaces: ['sub'] }, {}, []],
  ['a chat in no space counts as its own space, and its subagent doesn’t', { spaces: ['lost'] }, {}, ['lost']],
  ['a subagent in no space isn’t a space of its own either', { spaces: ['lostSub'] }, {}, []],
  ['the picked spaces kept for later change nothing while it’s on in every space', { picked: ['site'] }, {}, EVERYONE],
  ['switched off in a space: not its lead nor any subagent', {}, { game: ['files'] }, ['site', 'lost', 'lostSub']],
  ['switched off in a space beats being listed', { spaces: ['game', 'site'] }, { game: ['files'] }, ['site']],
  ['switched off for a subagent: not it, nor the ones it started; the one below those still has it', {}, { sub: ['files'] }, ['game', 'deep', 'site', 'lost', 'lostSub']],
  ['switched off for the lowest subagent: it alone', {}, { deep: ['files'] }, ['game', 'sub', 'subsub', 'site', 'lost', 'lostSub']],
  ['switched off in a chat in no space: it and its subagent', {}, { lost: ['files'] }, [...GAME, 'site']],
  ['another server switched off changes nothing', {}, { game: ['other'] }, EVERYONE],
  ['an off file that doesn’t read counts as none', {}, { game: '{oops', site: '{"files":true}' }, EVERYONE],
  ['only names count in an off file', {}, { game: '[1, null, "files"]' }, ['site', 'lost', 'lostSub']],
]

describe('who gets a server', () => {
  it.each(RULES)('%s', (_what, saved, off, getting) => {
    expect(kothar([server(saved)], off).getting()).toEqual(getting)
  })

  it('lists several in the order they were added', () => {
    const k = kothar([server({ id: 'b', name: 'B' }), server({ id: 'a', name: 'A', spaces: ['game'] }), server({ id: 'c', name: 'C', enabled: false })])
    expect([k.serversOf('game'), k.serversOf('site')]).toEqual([['B', 'A'], ['B']])
  })

  it('a call is refused with the same rule, read again when it’s made', async () => {
    const k = kothar([server()])
    k.store.setTools('files', [{ name: 'read', inputSchema: { type: 'object' } }], '')
    const [tool] = k.mcp.toolsFor!(chat('sub'), k.context, { listing: true }) as { run: (input: object, by: object) => Promise<unknown> }[]
    k.click('game', false)
    expect(await tool!.run({}, { caller: chat('sub'), host: k.context.host })).toEqual({ content: [{ type: 'text', text: 'Files is switched off for this chat' }], isError: true })
  })
})

// What a click in a chat's MCP tab saves, and who has the server after.
const CLICKS: [what: string, saved: Partial<ServerConfig>, off: Partial<Record<Who, string[]>>, click: [Who, boolean], after: { spaces: ServerConfig['spaces']; picked?: string[]; off: Partial<Record<Who, string[]>>; getting: Who[] }][] = [
  ['off in a space, on in every space', {}, {}, ['game', false], { spaces: 'all', off: { game: ['files'] }, getting: ['site', 'lost', 'lostSub'] }],
  ['… which was picked by itself before', { picked: ['game', 'site'] }, {}, ['game', false], { spaces: 'all', picked: ['site'], off: { game: ['files'] }, getting: ['site', 'lost', 'lostSub'] }],
  ['back on there', {}, { game: ['files', 'other'] }, ['game', true], { spaces: 'all', picked: ['game'], off: { game: ['other'] }, getting: EVERYONE }],
  ['on in a space, off elsewhere', { spaces: ['site'] }, { game: ['files'] }, ['game', true], { spaces: ['site', 'game'], off: { game: [] }, getting: [...GAME, 'site'] }],
  ['off in a listed space', { spaces: ['game', 'site'] }, {}, ['game', false], { spaces: ['site'], off: { game: ['files'] }, getting: ['site'] }],
  ['off for a subagent', {}, {}, ['sub', false], { spaces: 'all', off: { sub: ['files'] }, getting: ['game', 'deep', 'site', 'lost', 'lostSub'] }],
  ['back on for a subagent', {}, { sub: ['files', 'other'] }, ['sub', true], { spaces: 'all', off: { sub: ['other'] }, getting: EVERYONE }],
  ['on for a subagent whose space has it off: the space still decides', {}, { game: ['files'] }, ['sub', true], { spaces: 'all', off: { game: ['files'], sub: [] }, getting: ['site', 'lost', 'lostSub'] }],
]

describe('switching a server in a chat’s MCP tab', () => {
  it.each(CLICKS)('%s', async (_what, saved, off, [who, on], after) => {
    const k = kothar([server(saved)], off)
    k.serversOf('game')
    await k.click(who, on)
    expect(k.store.server('files')).toMatchObject({ spaces: after.spaces })
    expect(k.store.server('files')!.picked).toEqual(after.picked)
    for (const [id, ids] of Object.entries(after.off)) expect(k.off(id as Who), id).toEqual(ids)
    expect(k.getting()).toEqual(after.getting)
  })

  it('shows in a space each server on in Settings, and in a subagent the ones on in its space', () => {
    const k = kothar([server(), server({ id: 'idle', name: 'Idle', enabled: false }), server({ id: 'elsewhere', name: 'Elsewhere', spaces: ['site'] })], { sub: ['files'] })
    k.serversOf('game')
    const rows = (id: Who) => {
      const items = JSON.stringify(k.panel.render(chat(id), k.context)).matchAll(/"key":"(\w+)","label"/g)
      return [...items].map((match) => match[1])
    }
    expect([rows('game'), rows('sub'), rows('site')]).toEqual([['files', 'elsewhere'], ['files'], ['files', 'elsewhere']])
  })

  it('a deleted space leaves the lists it’s in, and only those', () => {
    const k = kothar([server({ spaces: ['game', 'site'] }), server({ id: 'every', name: 'Every', picked: ['game', 'site'] }), server({ id: 'other', name: 'Other', spaces: ['site'] })])
    k.mcp.onSpaceRemoved!({ id: 'game' } as never, k.context)
    expect(k.store.servers().map((one) => [one.id, one.spaces, one.picked])).toEqual([
      ['files', ['site'], undefined],
      ['every', 'all', ['site']],
      ['other', ['site'], undefined],
    ])
  })
})

it('saves an off file as it always has: ids once each, one line', () => {
  const written: [string, string][] = []
  const k = kothar([server()])
  const host = { ...k.context.host, chatStorage: () => ({ read: () => undefined, write: (file: string, text: string) => void written.push([file, text]) }) }
  k.mcp.onStart!({ ...k.context, host } as unknown as ExtensionContext)
  k.mcp.setChatOff('game', ['files', 'files', 'other'])
  expect(written).toEqual([[CHAT_OFF_FILE, '["files","other"]\n']])
})
