// The Kothar tab group in the user's Chrome (chrome-extension/agent.js) stays folded, or open, as the user last left it.
import { until } from '@kothar/core/test-wait'
import { expect, it } from 'vitest'
import { createAgent } from './chrome-extension/agent.js'
import { fakeChrome } from './test-chrome.ts'

// The extension on a fake Chrome, with the user on a tab of their own.
function setUp() {
  const fake = fakeChrome()
  const mine = fake.addTab({ url: 'https://mail.example', active: true })
  let time = 0
  const start = () => {
    const agent = createAgent({ chrome: fake.chrome, WebSocket: class {}, setTimer: () => 0, now: () => time })
    fake.tell(agent.events)
    return agent
  }
  let agent = start()
  const open = async (): Promise<number> => (await agent.call('create', { space: 'sales', url: 'https://example.com' })).tabId
  const group = () => [...fake.groups.values()].find((g) => g.title === 'Kothar')!
  const front = (windowId = 1) => [...fake.tabs.values()].filter((t) => t.windowId === windowId && t.active).map((t) => t.id)
  // What the user chose, as the extension has written it down.
  const kept = () => fake.store.local!.folded
  const closeAll = () => {
    const { id } = group()
    for (const tab of [...fake.tabs.values()]) if (tab.groupId === id) fake.tabs.delete(tab.id)
    fake.groups.delete(id)
    agent.events.onGroupRemoved({ id })
  }
  const again = (options?: { restarted: boolean }) => {
    fake.reloaded(options)
    agent = start()
  }
  const pageAsks = (tabId: number) => agent.events.onDebuggerEvent({ tabId }, 'Page.windowOpen', {})
  return { pageAsks, fake, mine, open, group, front, kept, closeAll, again, call: (method: string, params: object) => agent.call(method, { space: 'sales', ...params }), wait: (ms: number) => void (time += ms) }
}
// Every event Chrome told of has been handled: each only waits on the fake's own answers, never a timer.
const settled = () => new Promise((resolve) => setImmediate(resolve))

it('a new group starts folded, and stays so as tabs join it', async () => {
  const t = setUp()
  await t.open()
  expect(t.group()).toMatchObject({ title: 'Kothar', color: 'blue', collapsed: true })
  await t.open()
  expect(t.group().collapsed).toBe(true)
  expect(t.front()).toEqual([t.mine.id])
})

it('the group made again is folded or open as the user last left it, after a reload and a restart of Chrome too', async () => {
  const t = setUp()
  await t.open()
  t.fake.clickLabel(t.group().id)
  await until(() => t.kept() === false)
  await t.open()
  expect(t.group().collapsed).toBe(false)
  t.closeAll()
  await t.open()
  expect(t.group().collapsed).toBe(false)
  await settled()
  t.again()
  t.closeAll()
  await t.open()
  expect(t.group().collapsed).toBe(false)

  t.fake.clickLabel(t.group().id)
  await until(() => t.kept() === true)
  t.again({ restarted: true })
  t.closeAll()
  await t.open()
  expect(t.group().collapsed).toBe(true)
})

it('a tab an agent’s page opens goes behind the user’s own, and the group folds again', async () => {
  const t = setUp()
  const tabId = await t.open()
  // Two at once: the second comes before the first has gone behind.
  t.fake.newTabInGroup(t.group().id, { by: tabId })
  t.fake.newTabInGroup(t.group().id, { by: tabId })
  expect(t.group().collapsed).toBe(false)
  await until(() => t.group().collapsed === true)
  await settled()
  expect(t.front()).toEqual([t.mine.id])
  expect(t.group().collapsed).toBe(true)
  // Chrome's unfolding wasn't the user's choice.
  expect(t.kept()).toBe(true)
})

it('a tab the user opens in the group stays in front, even right after a page’s', async () => {
  const t = setUp()
  const tabId = await t.open()
  t.fake.newTabInGroup(t.group().id, { by: tabId })
  await until(() => t.group().collapsed === true)
  const theirs = t.fake.newTabInGroup(t.group().id)
  await settled()
  expect(t.front()).toEqual([theirs.id])
  expect(t.group().collapsed).toBe(false)
})

it('a page Chrome refused a new tab doesn’t claim one the user opens later', async () => {
  const t = setUp()
  const tabId = await t.open()
  t.pageAsks(tabId)
  t.wait(5000)
  const theirs = t.fake.newTabInGroup(t.group().id)
  await settled()
  expect(t.front()).toEqual([theirs.id])
})

it('never folds the group around a tab the user is on', async () => {
  const t = setUp()
  const tabId = await t.open()
  await t.fake.chrome.tabs.update(tabId, { active: true })
  const opened = t.fake.newTabInGroup(t.group().id, { by: tabId })
  await settled()
  expect(t.group().collapsed).toBe(false)
  expect(t.front()).toEqual([opened.id])
  // Going to one of its tabs unfolds the group, but says nothing of how the user keeps it.
  expect(t.kept()).toBe(true)
})

it('in a window opened for it, with no other tab, the group stays open', async () => {
  const t = setUp()
  t.fake.tabs.clear()
  t.fake.windows.length = 0
  await t.open()
  expect(t.group().collapsed).toBe(false)
  await settled()
  expect(t.kept()).toBeUndefined()
})

it('show_browser unfolds the group for its tab, and the next group is still folded', async () => {
  const t = setUp()
  const tabId = await t.open()
  expect(await t.call('focus', { tabId })).toEqual({ focused: true })
  expect(t.group().collapsed).toBe(false)
  expect(t.front()).toEqual([tabId])
  await settled()
  await t.fake.chrome.tabs.update(t.mine.id, { active: true })
  t.closeAll()
  await t.open()
  expect(t.group().collapsed).toBe(true)
})
