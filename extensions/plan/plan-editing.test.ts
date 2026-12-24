import { describe, expect, it } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { POPUP, planFrom, progressText, type Plan } from './index.ts'
import { type Agent, PLAN, start, textOf } from './plan-test-kit.ts'

const EDITED = { goal: 'Dark mode, toggled in Settings', steps: 'Add a theme setting\nDraw the switch', files: 'src/settings.tsx', risks: '', tests: 'A settings test' }

async function waitingPlan(input: Record<string, unknown> = PLAN) {
  const t = await start()
  const id = t.create('Space')
  t.flip(id, true)
  t.send(id, 'Add dark mode', t.submit(input))
  await t.waiting(id)
  return { t, id }
}

const buttonsOf = (view: unknown): string[] =>
  Array.isArray(view)
    ? view.flatMap(buttonsOf)
    : view && typeof view === 'object'
      ? [
          ...((view as { type?: string }).type === 'button' ? [(view as { label: string }).label] : []),
          ...Object.values(view).flatMap(buttonsOf),
        ]
      : []

const menuOf = (view: unknown): { label: string; action: { name: string }; danger?: boolean; confirm?: { ok?: string; danger?: boolean; body?: string } }[] =>
  Array.isArray(view)
    ? view.flatMap(menuOf)
    : view && typeof view === 'object'
      ? (view as { type?: string }).type === 'menu'
        ? (view as { items: never[] }).items
        : Object.values(view).flatMap(menuOf)
      : []

describe('Plan editing', () => {
  it('Edit on the bar keeps the plan waiting and opens a form whose exits are Save and Back', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'edit')
    const view = await t.panel(id)
    expect(view).toMatchObject({ children: [{ text: 'Edit plan' }, { text: 'Saving keeps the plan waiting for you to approve it.' }, { type: 'form', submit: { label: 'Save' }, cancel: { label: 'Back', action: { name: 'stopEditing' }, confirm: { text: 'Discard your changes?', ok: 'Discard', danger: true } } }] })
    expect(textOf(view)).not.toMatch(/Approve and start|Cancel plan/)
    expect(t.chatOf(id).status).toBe('waiting')
    expect(t.chatOf(id).waits).toHaveLength(1)
  })

  it('the tests field says Required only while it’s empty, never under one that’s filled in', async () => {
    type Field = { name: string; hint?: string }
    const testsField = (view: unknown) =>
      (JSON.parse(JSON.stringify(view)) as { children: { type: string; fields?: Field[] }[] }).children
        .find((child) => child.type === 'form')!
        .fields!.find((field) => field.name === 'tests')!
    const { t, id } = await waitingPlan()
    t.answer(id, 'edit')
    expect(testsField(await t.panel(id))).not.toHaveProperty('hint')
    // A plan handed in while the setting was off has no tests; with it back on, the empty field says it's needed.
    const empty = await start()
    const other = empty.create('Space')
    empty.handle({ type: 'extension.setValue', extensionId: 'plan', key: 'requireTests', value: false })
    empty.flip(other, true)
    empty.send(other, 'Add dark mode', empty.submit({ ...PLAN, tests: '' }))
    await empty.waiting(other)
    empty.handle({ type: 'extension.setValue', extensionId: 'plan', key: 'requireTests', value: true })
    empty.answer(other, 'edit')
    expect(testsField(await empty.panel(other))).toMatchObject({ hint: 'Required' })
  })

  it('Save keeps the wait pending with the edits, and Approve still starts the work with them', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'edit')
    const before = t.sessions.length
    await t.panelAction(id, { name: 'save', value: EDITED })
    await until(() => t.stored(id)?.goal === EDITED.goal)
    expect(t.stored(id)).toMatchObject({ status: 'proposed', steps: [{ text: 'Add a theme setting' }, { text: 'Draw the switch' }] })
    expect(t.chatOf(id).status).toBe('waiting')
    // The bar only says a plan waits; the edits show on the card.
    expect(t.chatOf(id).waits?.map((w) => w.text)).toEqual(['Plan ready'])
    expect(textOf(await t.card(id))).toContain(EDITED.goal)
    expect(t.sessions.length).toBe(before)
    expect(JSON.stringify(await t.panel(id))).not.toContain('"type":"form"')

    t.answer(id, 'approve')
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect(t.stored(id)?.status).toBe('approved')
    expect(t.sessions.at(-1)!.options.instructions).toContain(EDITED.goal)
  })

  it('Back drops the edits and shows the plan with the bar’s choices, Cancel plan behind a danger confirm', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'edit')
    await t.panel(id)
    await t.panelAction(id, { name: 'stopEditing' })
    const view = await t.panel(id, POPUP)
    expect(t.stored(id)?.goal).toBe(PLAN.goal)
    expect(t.chatOf(id).waits).toHaveLength(1)
    expect(buttonsOf(view)).toEqual(['Approve', 'Edit', 'Choose steps'])
    const cancel = menuOf(view).find((item) => item.label === 'Cancel plan')
    expect(cancel).toMatchObject({ action: { name: 'cancel' }, danger: true, confirm: { ok: 'Cancel plan', danger: true } })
    expect(cancel?.confirm?.body).toContain('the agent isn’t told')
  })

  it('Cancel plan from the menu ends the wait, marks the plan cancelled and leaves Plan first off', async () => {
    const { t, id } = await waitingPlan()
    await t.panelAction(id, { name: 'cancel' })
    await t.settled(id)
    expect(t.stored(id)?.status).toBe('cancelled')
    expect(t.chatOf(id).waits ?? []).toEqual([])
    t.send(id, 'Something else')
    await t.settled(id)
    expect(t.sessions.at(-1)!.options.readOnly).toBeUndefined()
  })

  it('Save on a waiting plan whose turn is no longer held keeps it waiting in the tab, with no error', async () => {
    const { t, id } = await waitingPlan()
    // Stop lets go of the held turn; the plan stays proposed. (Writing back no longer does: the plan waits again.)
    t.handle({ type: 'chat.interrupt', chatId: id })
    await t.settled(id)
    expect(t.stored(id)?.status).toBe('proposed')
    const seen: CoreMessage[] = []
    t.core.onMessage((m) => seen.push(m))
    await t.panelAction(id, { name: 'edit' })
    await t.panelAction(id, { name: 'save', value: EDITED })
    await until(() => t.stored(id)?.goal === EDITED.goal)
    expect(t.stored(id)?.status).toBe('proposed')
    expect(seen.some((m) => m.type === 'error')).toBe(false)
    expect(t.chatOf(id).waits ?? []).toEqual([])
    expect(t.chatOf(id).status).toBe('idle')
    expect(buttonsOf(await t.panel(id, POPUP))).toEqual(['Approve', 'Edit', 'Choose steps'])
  })
})

describe('Plan steps', () => {
  it('each step has its number as its one mark, and a word, the first one to do is Next, and the count keeps skipped apart', async () => {
    const { t, id } = await waitingPlan({ ...PLAN, steps: [...PLAN.steps, 'Write the docs'] })
    const tick: Agent = async (chatId, h) => {
      await h.callTool(chatId, 'update_plan_step', { step: 1, status: 'skipped' })
      await h.callTool(chatId, 'update_plan_step', { step: 2, status: 'done' })
    }
    t.queueAgent(tick)
    const before = t.sessions.length
    t.answer(id, 'approve')
    await until(() => t.sessions.length > before)
    await t.settled(id)
    const list = ((await t.panel(id, POPUP)) as { main: unknown }).main as { children: { type: string; items?: { label: string; badges?: { text: string }[] }[] }[] }
    const items = list.children.find((child) => child.type === 'list')!.items!
    expect(items.map((item) => [item.label, item.badges?.map((b) => b.text)])).toEqual([
      ['1. Add a theme setting', ['Skipped']],
      ['2. Draw the switch', ['Done']],
      ['3. Apply the theme on load', ['Next']],
      ['4. Write the docs', ['To do']],
    ])
    expect(textOf(list)).toContain('1 done, 1 skipped, 2 to go')
  })

  it('a waiting plan’s steps are all to do, with no Next mark', async () => {
    const { t, id } = await waitingPlan()
    const view = JSON.stringify(await t.panel(id, POPUP))
    expect(view).toContain('"label":"1. Add a theme setting"')
    expect(view).not.toContain('"text":"Next"')
    expect(textOf(await t.panel(id, POPUP))).toContain('3 steps')
    expect(textOf(await t.panel(id))).toContain('3 steps')
  })

  it('progressText never counts a skipped step as done', () => {
    const made = planFrom({ goal: 'g', steps: ['a', 'b', 'c', 'd', 'e', 'f'], tests: 't' }, { requireTests: true, now: new Date(0) }) as Plan
    const plan = (statuses: Plan['steps'][number]['status'][]): Plan => ({
      ...made,
      status: 'approved',
      steps: made.steps.map((step, i) => ({ ...step, status: statuses[i] ?? 'todo' })),
    })
    expect(progressText(plan(['done', 'done', 'skipped']))).toBe('2 done, 1 skipped, 3 to go')
    expect(progressText(plan(['done', 'done', 'done', 'done', 'done', 'skipped']))).toBe('5 done, 1 skipped')
    expect(progressText(plan(['done']))).toBe('1 done, 5 to go')
    expect(progressText(plan([]))).toBe('6 steps')
    expect(progressText({ ...made, status: 'proposed' })).toBe('6 steps')
  })
})
