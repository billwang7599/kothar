// The rules every session's instructions must keep, with Kothar's own extensions on, as an engine is sent them. Some
// engines (Claude Code) show an agent only tools' names until it looks one up, so a rule can't live only in a tool's
// description: these stay in the instructions however short they get.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { loadExtensions } from './extensions.ts'
import type { SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// Kothar's MCP server, as main.ts serves it: without it a session gets no tools, and so no tool list or tool rules.
async function serveMcp(core: Core) {
  const http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections())))
  const handler = core.serveMcp(`http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`)
  http.on('request', (request, response) => void handler(request, response))
}

async function spaceSession() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-agent-rules-')))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const project = join(home, 'project')
  mkdirSync(project)
  const sessions: SessionOptions[] = []
  const fake = createFakeAdapter((options) => (sessions.push(options), [{ type: 'text.delta', text: 'ok' } as FakeStep]), 0, { kotharMcp: true })
  const { extensions } = await loadExtensions(join(import.meta.dirname, '../../../extensions'))
  const core: Core = openCore({ garage: join(home, 'garage'), adapters: [fake], defaultEngine: 'fake', machine: sandboxingMachine, extensions })
  cleanups.push(() => core.close(true))
  await serveMcp(core)
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(home, 'work') }, () => {})
  core.handle({ type: 'chat.create', name: 'App', folders: [project] }, () => {})
  const id = core.chats().find((chat) => chat.name === 'App')!.id
  core.handle({ type: 'chat.send', chatId: id, text: 'hi' }, () => {})
  await until(() => sessions.length > 0, { what: 'the session' })
  return sessions.at(-1)!.instructions
}

it("keeps every safety and permission rule in a space's instructions", async () => {
  const instructions = await spaceSession()
  for (const rule of [
    // Stopping processes
    'Never stop processes by name or pattern: no pkill, killall',
    'Stop only processes you started yourself, by the PID you noted',
    // Processes
    'with the start_process tool, never in your shell’s background',
    'your session ends with your turn and takes those with it',
    'call list_processes first and use what is already running',
    // Subagents
    'Do the work yourself by default.',
    "so don't wait for it or poll it",
    // Memory
    'Your tool calls and their output are left out',
    'A line is a lead, not an answer',
    'find its latest mention and zoom until you have it whole',
    "(search for it, or zoom(id, 1)) and take it from there; if you can't, say you aren't sure",
    'Only when the user asks you to forget or remove something, forget(ids) removes those messages for good, after the user confirms.',
    'To find a specific detail (a name, an error, a decision), search first',
    // Learned: when to learn, and what to learn and not
    'Call learn on your own, at once and without asking',
    'Learn: standing rules, preferences and corrections',
    "Don't learn events, purchases, plans, dates",
    "Test: would a session that doesn't know this get something wrong",
    // An agent's own Chrome
    '`--use-mock-keychain --password-store=basic`',
  ]) {
    expect(instructions, rule).toContain(rule)
  }
})

it("lists Kothar's own tools by name, without the old names or their extensions' blurbs", async () => {
  const instructions = await spaceSession()
  expect(instructions).toContain('What you can use, from Kothar and from the extensions the user turned on')
  expect(instructions.split('\n')).toEqual(
    expect.arrayContaining([
      '- Subagents (spawn_subagent, review_subagent, stop_chat)',
      expect.stringMatching(/^- Memory \((learn, forget_learned, )?zoom, date, search\)$/),
      '- Processes (start_process, list_processes, read_output, stop_process)',
    ]),
  )
  expect(instructions).not.toContain('spawn_worker')
  expect(instructions).not.toContain('review_worker')
  // The memory format is explained once, not again for zoom's arguments (zoom's own description has them).
  expect(instructions).not.toContain('the two lines of n/2')
})
