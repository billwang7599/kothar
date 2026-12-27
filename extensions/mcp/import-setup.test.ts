// Import from your setup in a running core, with the stock MCP servers and Skills extensions: one setup.import makes
// a space per folder, adds and turns on the servers, links the skills folder and links the instruction file, and the
// new space's first session gets all of it. Nothing is written to the other apps' files.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { startCore } from '@kothar/core/main'
import type { Adapter, ClientMessage, CoreMessage, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { createSkillsExtension } from '../skills/index.ts'
import { createMcpExtension } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const temp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const put = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}
const snapshot = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((path) => `${path} ${statSync(join(dir, path)).mtimeMs}`)

async function start(home: string) {
  // A project's commands, as Claude Code's adapter finds them in .claude/commands (read for real in its own tests).
  const commandsIn: Adapter['commandsIn'] = async (_machine, folders) =>
    folders.flatMap((folder) => {
      const file = join(folder, '.claude', 'commands', 'deploy.md')
      try {
        return [{ name: 'deploy', file, description: 'Deploy the shop', body: readFileSync(file, 'utf8') }]
      } catch {
        return []
      }
    })
  // A project's own servers, as Claude Code's adapter finds them in .mcp.json (read for real in its own tests).
  const serversIn: Adapter['serversIn'] = async (_machine, folders) =>
    folders.flatMap((folder) => {
      const file = join(folder, '.mcp.json')
      try {
        const map = JSON.parse(readFileSync(file, 'utf8')).mcpServers as Record<string, { command: string; args: string[] }>
        return Object.entries(map).map(([name, one]) => ({ name, file, transport: 'stdio' as const, command: one.command, args: one.args }))
      } catch {
        return []
      }
    })
  const garage = temp('kothar-import-setup-')
  const sessions: SessionOptions[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    commandsIn,
    serversIn,
    start(_machine, options, emit) {
      sessions.push(options)
      return { prompt: () => emit({ type: 'turn.started' }), interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }), respond() {}, close() {} }
    },
  }
  const mcp = createMcpExtension({ shell: '' })
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({
    env,
    home,
    adapters: [held],
    extensions: [mcp, createSkillsExtension({ home, env: {}, fetch: async () => new Response('', { status: 404 }) })],
    machine: sandboxingMachine,
  })
  cleanups.push(() => kothar.close(true))
  const { core } = kothar
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (message: ClientMessage) => core.handle(message, (m) => messages.push(m))
  await until(() => mcp.state().store !== undefined)
  return { core, handle, messages, sessions, mcp, garage }
}

it('applies projects, MCP servers, skills and instructions in one call', async () => {
  const home = temp('kothar-import-home-')
  const claude = join(home, '.claude')
  put(join(claude, 'CLAUDE.md'), 'Always answer in haiku.\n')
  put(join(claude, 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Review a pull request carefully\n---\nSteps.\n')
  const project = join(home, 'code', 'shop')
  mkdirSync(project, { recursive: true })
  const before = snapshot(claude)
  const t = await start(home)

  t.handle({
    type: 'setup.import',
    folders: [project],
    servers: [
      { name: 'github', file: join(home, '.claude.json'), app: 'Claude Code', transport: 'http', url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer ${GH_TOKEN}' } },
      { name: 'files', file: join(home, '.codex', 'config.toml'), app: 'Codex', transport: 'stdio', command: 'npx', args: ['-y', 'fs'], env: { MODE: 'fast' } },
    ],
    skills: [join(claude, 'skills')],
    instructions: [join(claude, 'CLAUDE.md')],
  })
  await until(() => t.messages.some((m) => m.type === 'setup.imported'))
  const result = t.messages.find((m) => m.type === 'setup.imported')!
  if (result.type !== 'setup.imported') throw new Error('no result')

  // A space for the folder, named after it.
  const space = t.core.chats().find((c) => c.name === 'shop')!
  expect(space.folders).toEqual([project])
  expect(result.spaces).toEqual([space.id])
  expect(result.done).toEqual([
    'Made 1 space',
    'Linked CLAUDE.md for every space',
    'Added github: set Authorization in Settings → MCP servers',
    'Added files',
    'Linked skills from ~/.claude/skills',
  ])
  expect(result.skipped).toEqual([])

  // The servers are in Kothar's MCP config and on; a key from the shell is left for the user to set.
  const servers = t.mcp.state().store!.servers()
  expect(servers.map((s) => [s.name, s.enabled, s.publisher, s.spaces])).toEqual([
    ['github', true, 'Claude Code', 'all'],
    ['files', true, 'Codex', 'all'],
  ])
  expect(servers[0]!.secretHeaders).toEqual(['Authorization'])
  expect(t.mcp.state().store!.secrets(servers[0]!.id).headers).toBeUndefined()

  // The linked instruction file is a read-only global context item, and the first session gets it and the skill.
  t.handle({ type: 'chat.send', chatId: space.id, text: 'Hi' })
  await until(() => t.sessions.length > 0)
  expect(t.sessions[0]!.instructions).toContain('Always answer in haiku.')
  expect(t.sessions[0]!.instructions).toContain('review')
  const settings = JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8'))
  expect(settings.linkedInstructions).toEqual([join(claude, 'CLAUDE.md')])

  // Importing the same again leaves it all out, saying why.
  t.handle({ type: 'setup.import', folders: [], servers: [{ name: 'files', file: '/x', transport: 'stdio', command: 'npx', args: ['-y', 'fs'] }], skills: [join(claude, 'skills')], instructions: [join(claude, 'CLAUDE.md')] })
  await until(() => t.messages.filter((m) => m.type === 'setup.imported').length === 2)
  const again = t.messages.findLast((m) => m.type === 'setup.imported')!
  expect(again.type === 'setup.imported' && again.skipped).toEqual(['Some instruction files were already linked', 'files: you already have it as files', '~/.claude/skills: already linked'])

  // Unlinking drops it from every chat's context.
  t.handle({ type: 'instructions.unlink', path: join(claude, 'CLAUDE.md') })
  expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).linkedInstructions).toEqual([])

  // The other app's files are as they were.
  expect(snapshot(claude)).toEqual(before)
})

it('says so when a picked folder can’t be a space, and still does the rest', async () => {
  const home = temp('kothar-import-home-')
  const t = await start(home)
  t.handle({ type: 'setup.import', folders: [join(home, 'gone')], servers: [], skills: [], instructions: [join(home, 'nope.md')] })
  await until(() => t.messages.some((m) => m.type === 'setup.imported'))
  const result = t.messages.find((m) => m.type === 'setup.imported')!
  expect(result.type === 'setup.imported' && result.spaces).toEqual([])
  expect(result.type === 'setup.imported' && result.skipped.length).toBe(2)
})

it('copies the picked Claude Code commands, and the imported projects’ own, as skills', async () => {
  const home = temp('kothar-import-home-')
  const project = join(home, 'code', 'shop')
  put(join(project, '.claude', 'commands', 'deploy.md'), '---\ndescription: Deploy the shop\n---\nDeploy to $1.\n')
  const t = await start(home)
  const command = { name: 'review-pr', file: join(home, '.claude', 'commands', 'review-pr.md'), description: 'Review a pull request', body: 'Review PR $ARGUMENTS.', argumentHint: '[number]' }
  t.handle({ type: 'setup.import', folders: [project], servers: [], skills: [], instructions: [], commands: [command], projectCommands: true })
  await until(() => t.messages.some((m) => m.type === 'setup.imported'))
  const result = t.messages.find((m) => m.type === 'setup.imported')!
  expect(result.type === 'setup.imported' && result.done).toEqual(['Made 1 space', 'Copied 2 commands as skills (copies: later edits to the originals don’t follow)'])
  // Each is a skill of Kothar's own, in the agents' skill list.
  const space = t.core.chats().find((c) => c.name === 'shop')!
  t.handle({ type: 'chat.send', chatId: space.id, text: 'Hi' })
  await until(() => t.sessions.length > 0)
  expect(t.sessions[0]!.instructions).toContain('review-pr')
  expect(t.sessions[0]!.instructions).toContain('Deploy the shop')
  const skill = readFileSync(join(t.garage, 'extensions', 'skills', 'skills', 'review-pr', 'SKILL.md'), 'utf8')
  expect(skill).toContain('This was the Claude Code command /review-pr')
  expect(skill).toContain('(expected: [number])')
  expect(skill).toContain('Review PR $ARGUMENTS.')
  // Again: a skill of that name is there, so it's left out.
  t.handle({ type: 'setup.import', folders: [], servers: [], skills: [], instructions: [], commands: [command] })
  await until(() => t.messages.filter((m) => m.type === 'setup.imported').length === 2)
  const again = t.messages.findLast((m) => m.type === 'setup.imported')!
  expect(again.type === 'setup.imported' && again.skipped).toEqual(['/review-pr: A skill named review-pr already exists'])
})

// Cursor isn't an engine: the MCP servers and Skills extensions find its setup (Extension.findSetup), and the dialog
// lists it under "Cursor" beside the engines'. A project's own .cursor/mcp.json is read only on Import, when ticked.
it('offers Cursor’s servers and skills, and a picked project’s Cursor servers only when ticked', async () => {
  const home = temp('kothar-import-home-')
  const cursor = join(home, '.cursor')
  put(
    join(cursor, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        linear: { url: 'https://mcp.linear.example/sse' },
        github: { command: 'npx', args: ['-y', 'gh-mcp'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } },
        off: { command: 'npx', args: ['-y', 'off'], disabled: true },
      },
    }),
  )
  put(join(cursor, 'skills', 'release', 'SKILL.md'), '---\nname: release\ndescription: Cut a release\n---\nSteps.\n')
  const project = join(home, 'code', 'shop')
  put(join(project, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['-y', 'db-mcp'] } } }))
  const before = snapshot(cursor)
  const t = await start(home)

  t.handle({ type: 'projects.suggest' })
  await until(() => t.messages.some((m) => m.type === 'projects.suggested'))
  const found = t.messages.find((m) => m.type === 'projects.suggested')!
  if (found.type !== 'projects.suggested' || !found.setup) throw new Error('no answer')
  expect(found.setup.servers.map((s) => [s.name, s.app, s.engines, s.attention?.map((a) => a.kind)])).toEqual([
    ['linear', 'Cursor', ['Cursor'], ['signIn']],
    ['github', 'Cursor', ['Cursor'], expect.arrayContaining(['token'])],
  ])
  expect(found.setup.skills).toEqual([{ path: join(cursor, 'skills'), count: 1, engines: ['Cursor'] }])
  expect(found.setup.projectServers).toEqual([{ source: 'Cursor', file: join('.cursor', 'mcp.json') }])

  // Not ticked: the project's file isn't read.
  t.handle({ type: 'setup.import', folders: [project], servers: [found.setup.servers[0]!], skills: [], instructions: [] })
  await until(() => t.messages.some((m) => m.type === 'setup.imported'))
  expect(t.mcp.state().store!.servers().map((s) => s.name)).toEqual(['linear'])

  // Ticked: the picked project's servers come too, from Cursor; the skills folder is linked.
  const other = join(home, 'code', 'cafe')
  put(join(other, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['-y', 'db-mcp'] } } }))
  t.handle({ type: 'setup.import', folders: [other], servers: [], skills: [join(cursor, 'skills')], instructions: [], projectServers: true })
  await until(() => t.messages.filter((m) => m.type === 'setup.imported').length === 2)
  const result = t.messages.findLast((m) => m.type === 'setup.imported')!
  expect(result.type === 'setup.imported' && result.done).toEqual(['Made 1 space', 'Added db', 'Linked skills from ~/.cursor/skills'])
  expect(t.mcp.state().store!.servers().map((s) => [s.name, s.publisher])).toEqual([
    ['linear', 'Cursor'],
    ['db', 'Cursor'],
  ])

  // Once linked, Cursor's skills folder isn't offered again; Cursor's files are as they were.
  t.handle({ type: 'projects.suggest' })
  await until(() => t.messages.filter((m) => m.type === 'projects.suggested').length === 2)
  const again = t.messages.findLast((m) => m.type === 'projects.suggested')!
  expect(again.type === 'projects.suggested' && again.setup?.skills).toEqual([])
  expect(snapshot(cursor)).toEqual(before)
})

it('brings a picked project’s own servers for its engine and for Cursor on one tick, and neither without it', async () => {
  const home = temp('kothar-import-home-')
  const project = join(home, 'code', 'api')
  put(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { sentry: { command: 'npx', args: ['-y', 'sentry-mcp'] } } }))
  put(join(project, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['-y', 'db-mcp'] } } }))
  const before = snapshot(project)
  const t = await start(home)
  t.handle({ type: 'setup.import', folders: [project], servers: [], skills: [], instructions: [] })
  await until(() => t.messages.some((m) => m.type === 'setup.imported'))
  expect(t.mcp.state().store?.servers() ?? []).toEqual([])

  const other = join(home, 'code', 'web')
  put(join(other, '.mcp.json'), JSON.stringify({ mcpServers: { sentry: { command: 'npx', args: ['-y', 'sentry-mcp'] } } }))
  put(join(other, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['-y', 'db-mcp'] } } }))
  t.handle({ type: 'setup.import', folders: [other], servers: [], skills: [], instructions: [], projectServers: true })
  await until(() => t.messages.filter((m) => m.type === 'setup.imported').length === 2)
  expect(t.mcp.state().store!.servers().map((s) => [s.name, s.publisher])).toEqual([
    ['sentry', 'held'],
    ['db', 'Cursor'],
  ])
  expect(snapshot(project)).toEqual(before)
})

it('offers Cursor’s commands and imports them as skills, naming Cursor', async () => {
  const home = temp('kothar-import-home-')
  mkdirSync(join(home, '.cursor'), { recursive: true })
  const webapp = join(home, 'dev', 'webapp')
  const landing = join(home, 'dev', 'landing')
  mkdirSync(join(webapp, '.git'), { recursive: true })
  mkdirSync(landing, { recursive: true })
  const storage = join(home, '.config', 'Cursor', 'User', 'workspaceStorage')
  put(join(storage, 'a1', 'workspace.json'), JSON.stringify({ folder: `file://${webapp}` }))
  put(join(storage, 'b2', 'workspace.json'), JSON.stringify({ folder: `file://${landing}` }))
  put(join(storage, 'c3', 'workspace.json'), JSON.stringify({ folder: 'vscode-remote://ssh-remote+box/srv/app' }))
  put(join(home, '.cursor', 'commands', 'refactor.md'), '# Refactor for readability\nKeep behaviour the same.\n')
  const before = snapshot(join(home, '.cursor'))
  const t = await start(home)

  t.handle({ type: 'projects.suggest' })
  await until(() => t.messages.some((m) => m.type === 'projects.suggested'))
  const found = t.messages.find((m) => m.type === 'projects.suggested')!
  if (found.type !== 'projects.suggested' || !found.setup) throw new Error('no answer')
  // The projects come too (cursorFolders, imports.test.ts), but a temporary folder is never suggested, as here.
  expect(found.setup.commands.map((c) => [c.name, c.description, c.app, c.engines])).toEqual([['refactor', 'Refactor for readability', 'Cursor', ['Cursor']]])

  const [command] = found.setup.commands
  const { engines: _, ...picked } = command!
  t.handle({ type: 'setup.import', folders: [webapp], servers: [], skills: [], instructions: [], commands: [picked] })
  await until(() => t.messages.some((m) => m.type === 'setup.imported'))
  const result = t.messages.findLast((m) => m.type === 'setup.imported')!
  expect(result.type === 'setup.imported' && result.done).toEqual(['Made 1 space', 'Copied /refactor as skills (copies: later edits to the originals don’t follow)'])
  const skill = readFileSync(join(t.garage, 'extensions', 'skills', 'skills', 'refactor', 'SKILL.md'), 'utf8')
  expect(skill).toContain('This was the Cursor command /refactor')
  expect(snapshot(join(home, '.cursor'))).toEqual(before)
})

it('offers nothing from Cursor when it isn’t set up', async () => {
  const home = temp('kothar-import-home-')
  const t = await start(home)
  t.handle({ type: 'projects.suggest' })
  await until(() => t.messages.some((m) => m.type === 'projects.suggested'))
  const found = t.messages.find((m) => m.type === 'projects.suggested')!
  expect(found.type === 'projects.suggested' && found.setup).toEqual({ servers: [], skills: [], instructions: [], commands: [] })
})
