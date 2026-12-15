import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { createAccountRotation, SWITCH } from './account-rotation/index.ts'
import bookmarks from './bookmarks/index.ts'
import { ADD_OWN } from './mcp/market.ts'
import { createMcpExtension } from './mcp/index.ts'
import { createPlanExtension } from './plan/index.ts'
import { createProcessesExtension } from './processes/index.ts'
import { createReconnect } from './reconnect/index.ts'
import { createSkillsExtension } from './skills/index.ts'

// The core pieces (Skills, Plan, Usage limits, MCP servers, Processes, Reconnect) are part of Kothar: always on, with
// no switch. A garage from when they had one comes back with them on and everything else it held kept. Bookmarks
// stays switchable.

const CORE = ['skills', 'plan', 'account-rotation', 'mcp', 'processes', 'reconnect']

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
    createSkillsExtension({ home, env: {}, fetch, bundled: [] }),
    createPlanExtension(),
    createAccountRotation(),
    createMcpExtension({ fetch }),
    createProcessesExtension().extension,
    createReconnect(),
    bookmarks,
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

it('marks the core pieces always on, and leaves Bookmarks switchable', async () => {
  const t = await start()
  for (const id of CORE) expect(t.info(id), id).toMatchObject({ enabled: true, alwaysOn: true })
  expect(t.info('bookmarks')?.alwaysOn).toBeUndefined()
})

it('turns back on a core piece the user had turned off, and keeps its settings', async () => {
  const off = Object.fromEntries(CORE.map((id) => [id, { enabled: false }]))
  const t = await start({
    extensions: { ...off, reconnect: { enabled: false, maxWait: 30 }, 'account-rotation': { enabled: false, nextModel: false }, bookmarks: { enabled: false } },
  })
  expect(t.on()).toEqual({ ...Object.fromEntries(CORE.map((id) => [id, true])), bookmarks: false })
  const saved = t.settings().extensions!
  // The dead switches are gone; what else was saved stays.
  for (const id of CORE) expect(saved[id]?.enabled, id).toBeUndefined()
  expect(saved.reconnect).toEqual({ maxWait: 30 })
  expect(saved['account-rotation']).toEqual({ nextModel: false })
  expect(saved.bookmarks).toEqual({ enabled: false })
  expect(t.info('reconnect')?.values.maxWait).toBe(30)
})

it('keeps automatic account switching as the user had it: on only if Usage limits was on', async () => {
  const wasOn = await start({ extensions: { 'account-rotation': { enabled: true } } })
  expect(wasOn.info('account-rotation')?.values[SWITCH]).toBe(true)
  expect(wasOn.settings().extensions!['account-rotation']).toEqual({ [SWITCH]: true })

  const wasOff = await start({ extensions: { 'account-rotation': { enabled: false } } })
  expect(wasOff.info('account-rotation')?.values[SWITCH]).toBe(false)

  const fresh = await start()
  expect(fresh.info('account-rotation')?.values[SWITCH]).toBe(false)
})

it("refuses to turn a core piece off, and lets Bookmarks' switch work", async () => {
  const t = await start()
  expect(() => t.core.handle({ type: 'extension.setEnabled', extensionId: 'skills', enabled: false }, () => {})).toThrow("can't be turned off")
  expect(t.info('skills')?.enabled).toBe(true)
  await t.send({ type: 'extension.setEnabled', extensionId: 'bookmarks', enabled: false })
  expect(t.info('bookmarks')?.enabled).toBe(false)
})

it("keeps the Marketplace's Tools section and each server's own switch, after MCP servers had been turned off", async () => {
  const t = await start({ extensions: { mcp: { enabled: false } } })
  const items = () => t.info('mcp')?.market?.items ?? []
  expect(t.info('mcp')?.market?.kind).toBe('tool')
  expect(items()[0]).toMatchObject({ id: ADD_OWN })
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
