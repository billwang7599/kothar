import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import homeExtension from './home/index.ts'
import { ADD_OWN } from './mcp/market.ts'
import { createMcpExtension } from './mcp/index.ts'
import { createMemoryExtension } from './memory/index.ts'
import { createPlanExtension } from './plan/index.ts'
import { createProcessesExtension } from './processes/index.ts'
import { createReconnect } from './reconnect/index.ts'
import { createSkillsExtension } from './skills/index.ts'

// The core pieces (Home, Skills, Plan, MCP servers, Processes, Reconnect) are part of Kothar: always on, with no switch.
// (Usage limits, the meter and its warnings, is in the core and the app itself; switching accounts at a limit left for
// the Marketplace.) A garage from when they had one comes back with them on and everything else it held kept. Memory
// stays switchable.

const CORE = ['home', 'skills', 'plan', 'mcp', 'processes', 'reconnect']

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

async function start(saved?: object) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-core-pieces-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  if (saved) writeFileSync(join(garage, 'settings.json'), JSON.stringify(saved))
  const home = join(garage, 'home')
  mkdirSync(home)
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const fetch = async () => new Response('', { status: 404 })
  const extensions = [
    homeExtension,
    createSkillsExtension({ home, env: {}, fetch, bundled: [] }),
    createPlanExtension(),
    createMcpExtension({ fetch }),
    createProcessesExtension().extension,
    createReconnect(),
    createMemoryExtension(),
  ]
  const kothar = await startCore({ env, home, adapters: [createFakeAdapter()], extensions, machine: sandboxingMachine })
  cleanups.push(() => kothar.close(true))
  const { core } = kothar
  const replies: CoreMessage[] = []
  const send = (m: Parameters<typeof core.handle>[0]) => core.handle(m, (r) => replies.push(r))
  const info = (id: string) => core.extensions().find((e) => e.id === id)
  const on = () => Object.fromEntries(core.extensions().map((e) => [e.id, e.enabled]))
  const settings = () => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')) as { extensions?: Record<string, Record<string, unknown>> }
  return { core, replies, send, info, on, settings }
}

it('marks the core pieces always on, and leaves Memory switchable', async () => {
  const t = await start()
  for (const id of CORE) expect(t.info(id), id).toMatchObject({ enabled: true, alwaysOn: true })
  expect(t.info('memory')?.alwaysOn).toBeUndefined()
})

it('a fresh garage, with no settings saved, has Memory on: nothing needs to pick it', async () => {
  const t = await start()
  expect(t.info('memory')?.enabled).toBe(true)
})

it('turns back on a core piece the user had turned off, and keeps its settings', async () => {
  const off = Object.fromEntries(CORE.map((id) => [id, { enabled: false }]))
  const t = await start({
    extensions: { ...off, reconnect: { enabled: false, maxWait: 30 }, memory: { enabled: false } },
  })
  expect(t.on()).toEqual({ ...Object.fromEntries(CORE.map((id) => [id, true])), memory: false })
  const saved = t.settings().extensions!
  // The dead switches are gone; what else was saved stays.
  for (const id of CORE) expect(saved[id]?.enabled, id).toBeUndefined()
  expect(saved.reconnect).toEqual({ maxWait: 30 })
  expect(saved.memory).toMatchObject({ enabled: false })
  expect(t.info('reconnect')?.values.maxWait).toBe(30)
})

it("refuses to turn a core piece off, and lets Memory's switch work", async () => {
  const t = await start()
  expect(() => t.core.handle({ type: 'extension.setEnabled', extensionId: 'skills', enabled: false }, () => {})).toThrow("can't be turned off")
  expect(t.info('skills')?.enabled).toBe(true)
  await t.send({ type: 'extension.setEnabled', extensionId: 'memory', enabled: false })
  expect(t.info('memory')?.enabled).toBe(false)
})

it("keeps the Marketplace's Tools section and each server's own switch, after MCP servers had been turned off", async () => {
  const t = await start({ extensions: { mcp: { enabled: false } } })
  const items = () => t.info('mcp')?.market?.items ?? []
  expect(t.info('mcp')?.market?.kind).toBe('tool')
  expect(t.info('mcp')?.market?.add).toMatchObject({ item: ADD_OWN, label: 'Add your own server' })
  const add = (name: string, value?: unknown) =>
    t.send({ type: 'extension.market.action', extensionId: 'mcp', item: ADD_OWN, action: { name, ...(value !== undefined && { value: value as never }) } })
  const installed = () => items().filter((i) => i.installed)
  await add('pastePreview', { text: 'https://mcp.example.test/mcp' })
  await add('pasteAdd')
  await until(() => installed().length === 1)
  // Uninstalling a server still works on its own.
  await t.send({ type: 'extension.market.uninstall', extensionId: 'mcp', item: installed()[0]!.id })
  await until(() => installed().length === 0)
  expect(t.replies.filter((r) => 'error' in r)).toEqual([])
})

it('a fresh install has Home, the built-in assistant, with its chat, and no way to turn it off', async () => {
  const t = await start()
  expect(t.core.chats().filter((c) => c.extension === 'home').map((c) => c.id)).toEqual(['main'])
  expect(() => t.core.handle({ type: 'extension.setEnabled', extensionId: 'home', enabled: false }, () => {})).toThrow("can't be turned off")
  expect(t.core.chats().some((c) => c.id === 'main')).toBe(true)
})
