// Import from your setup in a running core, with the stock MCP servers and Skills extensions: one setup.import makes
// a space per folder, adds and turns on the servers, links the skills folder and links the instruction file, and the
// new space's first session gets all of it. Nothing is written to the other apps' files.
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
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
  const garage = temp('kothar-import-setup-')
  const sessions: SessionOptions[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    commandsIn,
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

it('says so when a picked folder can’t be a space, and still does the rest', async () => {
  const home = temp('kothar-import-home-')
  const t = await start(home)
  t.handle({ type: 'setup.import', folders: [join(home, 'gone')], servers: [], skills: [], instructions: [join(home, 'nope.md')] })
  await until(() => t.messages.some((m) => m.type === 'setup.imported'))
  const result = t.messages.find((m) => m.type === 'setup.imported')!
  expect(result.type === 'setup.imported' && result.spaces).toEqual([])
  expect(result.type === 'setup.imported' && result.skipped.length).toBe(2)
})

// Cursor isn't an engine: the MCP servers and Skills extensions find its setup (Extension.findSetup), and the dialog
// lists it under "Cursor" beside the engines'. A project's own .cursor/mcp.json is read only on Import, when ticked.
it('offers nothing from Cursor when it isn’t set up', async () => {
  const home = temp('kothar-import-home-')
  const t = await start(home)
  t.handle({ type: 'projects.suggest' })
  await until(() => t.messages.some((m) => m.type === 'projects.suggested'))
  const found = t.messages.find((m) => m.type === 'projects.suggested')!
  expect(found.type === 'projects.suggested' && found.setup).toEqual({ servers: [], skills: [], instructions: [], commands: [] })
})
