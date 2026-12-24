import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { ADD_OWN } from './mcp/market.ts'
import { createMcpExtension } from './mcp/index.ts'
import { ADD_ITEM, createSkillsExtension } from './skills/index.ts'

// Skills and MCP servers are built in: with the Marketplace's switch off, the user still writes, imports and deletes
// skills and adds servers, through the same Skills and Tools tabs.

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-market-off-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ marketplace: false }))
  const home = join(garage, 'home')
  mkdirSync(home)
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const fetch = async () => new Response('', { status: 404 })
  const skills = createSkillsExtension({ home, env: {}, fetch, bundled: [] })
  const mcp = createMcpExtension({ fetch })
  const kothar = await startCore({ env, home, adapters: [createFakeAdapter()], extensions: [skills, mcp], machine: sandboxingMachine })
  cleanups.push(() => kothar.close(true))
  const { core } = kothar
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const send = async (m: Parameters<typeof core.handle>[0]) => {
    core.handle(m, (r) => replies.push(r))
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const items = (id: string) => core.extensions().find((e) => e.id === id)?.market?.items ?? []
  return { core, home, messages, replies, send, items }
}

it('with the Marketplace off, the Skills tab writes, imports, turns off and deletes skills', async () => {
  const t = await start()
  expect(t.core.marketplace()).toBe(false)
  const act = (item: string, name: string, value?: unknown) =>
    t.send({ type: 'extension.market.action', extensionId: 'skills', item, action: { name, ...(value !== undefined && { value: value as never }) } })

  await act(ADD_ITEM, 'write', { name: 'Release notes', description: 'Writes release notes', body: '1. List the PRs\n' })
  expect(t.items('skills')).toMatchObject([{ id: 'release-notes', installed: true, badge: { text: 'On' } }])

  const folder = join(t.home, 'my-skills', 'tidy')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: tidy\ndescription: Tidies a repo\n---\nDo it.\n')
  await act(ADD_ITEM, 'import', { from: folder })
  expect(t.items('skills').map((i) => i.id).sort()).toEqual(['release-notes', 'tidy'])

  await act('tidy', 'off', 'tidy')
  expect(t.items('skills').find((i) => i.id === 'tidy')).toMatchObject({ off: true })
  await t.send({ type: 'extension.market.uninstall', extensionId: 'skills', item: 'tidy' })
  expect(t.items('skills').map((i) => i.id)).toEqual(['release-notes'])
  // Nothing went through the Marketplace's own handlers, which the switch closes.
  expect(t.replies.filter((r) => 'error' in r)).toEqual([])
})

it('with the Marketplace off, the Tools tab adds a server of your own', async () => {
  const t = await start()
  expect(t.items('mcp').some((item) => item.id === ADD_OWN)).toBe(false)
  const act = (name: string, value?: unknown) =>
    t.send({ type: 'extension.market.action', extensionId: 'mcp', item: ADD_OWN, action: { name, ...(value !== undefined && { value: value as never }) } })
  await act('pastePreview', { text: 'https://mcp.example.test/mcp' })
  await act('pasteAdd')
  expect(t.items('mcp').filter((i) => i.installed)).toHaveLength(1)
  expect(t.replies.filter((r) => 'error' in r)).toEqual([])
})
