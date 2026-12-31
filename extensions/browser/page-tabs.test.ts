// Whose a new tab is, through the Kothar Chrome extension (chrome-extension/agent.js): the space's whose page opened it,
// though Chrome names the tab in front as its opener, and never one the user opened.
import { until } from '@kothar/core/test-wait'
import { expect, it } from 'vitest'
import { createAgent } from './chrome-extension/agent.js'
import { fakeChrome } from './test-chrome.ts'

// Two spaces' tabs, being driven, behind the user's own.
async function setUp() {
  const fake = fakeChrome()
  const mine = fake.addTab({ url: 'https://mail.example', active: true })
  const agent = createAgent({ chrome: fake.chrome, WebSocket: class {}, setTimer: () => 0 })
  fake.tell(agent.events)
  const open = async (space: string): Promise<number> => {
    const { tabId } = await agent.call('create', { space, url: `https://${space}.example` })
    await agent.call('attach', { space, tabId })
    return tabId
  }
  const sales = await open('sales')
  const web = await open('web')
  const tabs = async (space: string): Promise<number[]> => (await agent.call('tabs', { space })).map((t: { tabId: number }) => t.tabId)
  const group = fake.tabs.get(sales)!.groupId
  return { fake, agent, mine, sales, web, tabs, group, front: (id: number) => fake.chrome.tabs.update(id, { active: true }) }
}
// Every event Chrome told of has been handled: each only waits on the fake's own answers, never a timer.
const settled = () => new Promise((resolve) => setImmediate(resolve))

it('a tab an agent’s page opens is its space’s, and only that one’s', async () => {
  const t = await setUp()
  const opened = t.fake.newTabInGroup(t.group, { by: t.web })
  await until(async () => (await t.tabs('web')).includes(opened.id))
  expect(await t.tabs('web')).toEqual([t.web, opened.id])
  expect(await t.tabs('sales')).toEqual([t.sales])
  // Asking whose it is leaves nothing attached to it.
  await settled()
  expect([...t.fake.attached]).toEqual([t.sales, t.web])
  // Its own pages' tabs are the space's too, and it closes like the rest.
  await t.agent.call('attach', { space: 'web', tabId: opened.id })
  const next = t.fake.newTabInGroup(t.group, { by: opened.id })
  await until(async () => (await t.tabs('web')).includes(next.id))
  await t.agent.call('close', { space: 'web', tabId: next.id })
  expect(t.fake.tabs.has(next.id)).toBe(false)
})

it('two spaces’ pages opening tabs at once each get their own, though Chrome names the first as the second’s opener', async () => {
  const t = await setUp()
  const first = t.fake.newTabInGroup(t.group, { by: t.sales })
  const second = t.fake.newTabInGroup(t.group, { by: t.web })
  expect(second.openerTabId).toBe(first.id)
  await until(async () => (await t.tabs('web')).length === 2 && (await t.tabs('sales')).length === 2)
  expect(await t.tabs('sales')).toEqual([t.sales, first.id])
  expect(await t.tabs('web')).toEqual([t.web, second.id])
})

it('a page behind another space’s tab in front opens a tab of its own space', async () => {
  const t = await setUp()
  await t.front(t.sales)
  const opened = t.fake.newTabInGroup(t.group, { by: t.web })
  await until(async () => (await t.tabs('web')).length === 2)
  expect(await t.tabs('web')).toEqual([t.web, opened.id])
  expect(await t.tabs('sales')).toEqual([t.sales])
})

it('a tab the user opens is never an agent’s, even from an agent’s tab', async () => {
  const t = await setUp()
  await t.front(t.sales)
  // New tab in group, then a Cmd+click on a link in the agent's page: Chrome names the agent's tab as the opener of both.
  const blank = t.fake.newTabInGroup(t.group)
  expect(blank.openerTabId).toBe(t.sales)
  const link = t.fake.addTab({ groupId: t.group, openerTabId: t.sales, pendingUrl: 'https://sales.example/link' })
  t.agent.events.onTabCreated({ ...link })
  await settled()
  expect(await t.tabs('sales')).toEqual([t.sales])
  expect([...t.fake.attached]).toEqual([t.sales, t.web])
})

it('one from the user’s own tab in the group, or whose opener can’t be known, stays nobody’s', async () => {
  const t = await setUp()
  const theirs = t.fake.newTabInGroup(t.group)
  const fromTheirs = t.fake.newTabInGroup(t.group, { by: theirs.id })
  await settled()
  await t.front(t.sales)
  const attach = t.fake.chrome.debugger.attach
  t.fake.chrome.debugger.attach = async () => {
    throw new Error('Cannot attach to this target.')
  }
  const unknown = t.fake.newTabInGroup(t.group, { by: t.web })
  await settled()
  t.fake.chrome.debugger.attach = attach
  expect(await t.tabs('sales')).toEqual([t.sales])
  expect(await t.tabs('web')).toEqual([t.web])
  expect([theirs.id, fromTheirs.id, unknown.id].every((id) => t.fake.tabs.has(id))).toBe(true)
})
