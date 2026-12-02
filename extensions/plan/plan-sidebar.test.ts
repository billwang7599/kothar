import { describe, expect, it } from 'vitest'
import type { ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import { until } from '@kothar/core/test-wait'
import plan, { POPUP, TAB, shortProgress, titleOf, type Plan } from './index.ts'
import { type Agent, PLAN, start, textOf } from './plan-test-kit.ts'

const LONG_GOAL =
  'Comb through every core UI surface and every core extension and make the whole app intuitive and easy to use, ' +
  'judged against Apple HIG and the best apps of its kind.\nThen write up what changed for the release notes.'

async function waitingPlan(input: Record<string, unknown> = PLAN, given?: Awaited<ReturnType<typeof start>>) {
  const t = given ?? (await start())
  const id = t.create(given ? 'Other' : 'Space')
  t.flip(id, true)
  t.send(id, 'Add dark mode', t.submit(input))
  await t.waiting(id)
  return { t, id }
}

const rowsOf = (view: unknown): ExtensionListItem[] =>
  Array.isArray(view)
    ? view.flatMap(rowsOf)
    : view && typeof view === 'object'
      ? (view as { type?: string }).type === 'list'
        ? (view as { items: ExtensionListItem[] }).items
        : Object.values(view).flatMap(rowsOf)
      : []
const buttonsOf = (view: unknown): string[] =>
  Array.isArray(view)
    ? view.flatMap(buttonsOf)
    : view && typeof view === 'object'
      ? (view as { type?: string }).type === 'button'
        ? [(view as { label: string }).label]
        : Object.values(view).flatMap(buttonsOf)
      : []
const hasType = (view: unknown, type: string): boolean =>
  Array.isArray(view)
    ? view.some((v) => hasType(v, type))
    : !!view && typeof view === 'object' && ((view as { type?: string }).type === type || Object.values(view).some((v) => hasType(v, type)))

describe('the Plan tab is one row per plan, which opens the popup', () => {
  it('has a popup panel beside its tab', () => {
    expect(plan.panels?.map((p) => [p.id, p.placement ?? 'tab'])).toEqual([
      [TAB, 'tab'],
      [POPUP, 'popup'],
    ])
  })

  it('shows a waiting plan as its title, status and step count, with Approve, and no steps or menu', async () => {
    const { t, id } = await waitingPlan()
    const tab = (await t.panel(id)) as ExtensionView
    const rows = rowsOf(tab)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      label: PLAN.goal,
      badges: [{ text: 'Waiting for you' }],
      detail: '3 steps',
      action: { name: 'open' },
      popup: POPUP,
    })
    for (const step of PLAN.steps) expect(textOf(tab)).not.toContain(step)
    expect(hasType(tab, 'heading')).toBe(false)
    expect(hasType(tab, 'menu')).toBe(false)
    // Approve stays one click away; the rest of the bar's choices are in the popup.
    expect(buttonsOf(tab)).toEqual(['Approve'])
  })

  it('cuts a long prompt to its first line, never the whole of it', async () => {
    const { t, id } = await waitingPlan({ ...PLAN, goal: LONG_GOAL })
    const tab = await t.panel(id)
    const label = rowsOf(tab)[0]!.label
    expect(label.endsWith('…')).toBe(true)
    expect(label.length).toBeLessThanOrEqual(57)
    expect(LONG_GOAL.startsWith(label.slice(0, -1))).toBe(true)
    expect(textOf(tab)).not.toContain('Apple HIG')
    expect(textOf(tab)).not.toContain('release notes')
  })

  it('the popup lists plans as Notes and Artifacts list theirs: this space, then All, one row a chat', async () => {
    const { t, id } = await waitingPlan(PLAN)
    const other = await waitingPlan({ ...PLAN, goal: 'Other goal' }, t)
    let split = (await t.panel(id, POPUP)) as Extract<ExtensionView, { type: 'split' }>
    expect(JSON.stringify(split.side)).toContain('"type":"breadcrumb"')
    expect(rowsOf(split.side).map((r) => r.detail?.split(' · ')[0])).toEqual(['This space'])
    await t.panelAction(id, { name: 'place', value: 'all' }, POPUP)
    split = (await t.panel(id, POPUP)) as Extract<ExtensionView, { type: 'split' }>
    const rows = rowsOf(split.side)
    expect(rows).toHaveLength(2)
    expect(rows[0]!.key).toBe(id)
    expect(rows[1]).toMatchObject({ key: other.id, badges: [{ text: 'Waiting for you' }] })
    // Picking another space's row shows its plan beside the list, and its Approve acts on that plan.
    await t.panelAction(id, rows[1]!.action!, POPUP)
    split = (await t.panel(id, POPUP)) as Extract<ExtensionView, { type: 'split' }>
    expect(textOf(split.main)).toContain('Other goal')
    await t.panelAction(id, { name: 'approve' }, POPUP)
    expect(t.stored(other.id)?.status).toBe('approved')
    expect(t.stored(id)?.status).toBe('proposed')
  })

  it('the popup has the whole prompt, every step and the plan’s choices', async () => {
    const { t, id } = await waitingPlan({ ...PLAN, goal: LONG_GOAL })
    await t.panelAction(id, { name: 'open' })
    const split = (await t.panel(id, POPUP)) as Extract<ExtensionView, { type: 'split' }>
    const popup = split.main
    expect(textOf(popup)).toContain(LONG_GOAL)
    expect(rowsOf(popup).map((r) => r.label)).toEqual(PLAN.steps.map((s, i) => `○ ${i + 1}. ${s}`))
    expect(buttonsOf(popup)).toEqual(['Approve', 'Edit', 'Choose steps'])
    expect(JSON.stringify(popup)).toContain('"label":"Cancel plan"')
    expect(JSON.stringify(popup)).toContain('"label":"Clear plan"')
    // Opening it changes nothing.
    expect(t.stored(id)?.status).toBe('proposed')
    expect(t.chatOf(id).waits).toHaveLength(1)
  })

  it('Approve in the tab starts the work, and the tab then counts steps done', async () => {
    const { t, id } = await waitingPlan()
    const tick: Agent = async (chatId, h) => void (await h.callTool(chatId, 'update_plan_step', { step: 1, status: 'done' }))
    t.queueAgent(tick)
    const before = t.sessions.length
    await t.panelAction(id, { name: 'approve' })
    await until(() => t.sessions.length > before)
    await t.settled(id)
    const tab = await t.panel(id)
    expect(rowsOf(tab)[0]).toMatchObject({ badges: [{ text: 'Approved' }], detail: '1 of 3 done' })
    expect(buttonsOf(tab)).toEqual([])
  })

  it('Edit from the bar still shows its form in the tab, as a wait button can’t open the popup', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'edit')
    expect(hasType(await t.panel(id), 'form')).toBe(true)
    expect(hasType(await t.panel(id, POPUP), 'form')).toBe(true)
  })

  it('titleOf and shortProgress', () => {
    expect(titleOf('Ship it')).toBe('Ship it')
    expect(titleOf('\n  Ship it  \nThen tag it')).toBe('Ship it …')
    expect(titleOf('one two three four five', 12)).toBe('one two…')
    expect(titleOf('abcdefghijklmnop', 5)).toBe('abcde…')
    const base: Plan = { goal: 'G', files: [], risks: [], tests: '', createdAt: '', status: 'approved', steps: [] }
    expect(shortProgress({ ...base, status: 'proposed', steps: [{ text: 'a', status: 'todo' }] })).toBe('1 step')
    expect(shortProgress({ ...base, steps: [{ text: 'a', status: 'done' }, { text: 'b', status: 'skipped' }, { text: 'c', status: 'todo' }] })).toBe('2 of 3 done')
  })
})
