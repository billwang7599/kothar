import { describe, expect, it } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { PARTLY_APPROVED_PROMPT, partlyApprovedText } from './index.ts'
import { PLAN, start, textOf } from './plan-test-kit.ts'

async function waitingPlan() {
  const t = await start()
  const id = t.create('Space')
  t.flip(id, true)
  t.send(id, 'Add dark mode', t.submit(PLAN))
  await t.waiting(id)
  return { t, id }
}

type Row = {
  label: string
  detail?: string
  badges?: { text: string }[]
  action?: { name: string; value?: unknown }
  button?: { label: string; action: { name: string; value?: unknown }; switch?: boolean; pressed?: boolean; hint?: string }
}
const rowsOf = (view: unknown): Row[] =>
  Array.isArray(view)
    ? view.flatMap(rowsOf)
    : view && typeof view === 'object'
      ? (view as { type?: string }).type === 'list'
        ? (view as { items: Row[] }).items
        : Object.values(view).flatMap(rowsOf)
      : []
const formOf = (view: unknown): { submit: { label: string; action: string } } | undefined =>
  Array.isArray(view)
    ? view.map(formOf).find(Boolean)
    : view && typeof view === 'object'
      ? (view as { type?: string }).type === 'form'
        ? (view as never)
        : Object.values(view).map(formOf).find(Boolean)
      : undefined

describe('approving a plan one step at a time', () => {
  it('Choose steps on the bar keeps the plan waiting and lists each step to approve or send back', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'choose')
    const view = await t.panel(id)
    expect(textOf(view)).toContain('Choose steps')
    expect(rowsOf(view).map((r) => r.label)).toEqual(['1. Add a theme setting', '2. Draw the switch', '3. Apply the theme on load'])
    expect(rowsOf(view)[1]!.button).toMatchObject({ action: { name: 'toggleStep', value: 1 }, switch: true, pressed: true })
    expect(formOf(view)?.submit).toEqual({ label: 'Approve all', action: 'approveSome' })
    expect(t.chatOf(id).status).toBe('waiting')
    expect(t.chatOf(id).waits).toHaveLength(1)
  })

  it('approves the kept steps, marks the rest skipped with the note, and tells the agent which', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'choose')
    await t.panel(id)
    await t.panelAction(id, { name: 'toggleStep', value: 1 })
    const view = await t.panel(id)
    expect(rowsOf(view).map((r) => r.detail)).toEqual([undefined, 'Sent back', undefined])
    expect(rowsOf(view).map((r) => r.button?.pressed)).toEqual([true, false, true])
    expect(formOf(view)?.submit.label).toBe('Approve 2 of 3')
    const before = t.sessions.length
    await t.panelAction(id, { name: 'approveSome', value: { note: 'Keep the existing toggle component' } })
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect(t.stored(id)).toMatchObject({
      status: 'approved',
      steps: [
        { text: 'Add a theme setting', status: 'todo' },
        { text: 'Draw the switch', status: 'skipped', note: 'Sent back: Keep the existing toggle component' },
        { text: 'Apply the theme on load', status: 'todo' },
      ],
    })
    expect(t.chatOf(id).waits ?? []).toEqual([])
    expect(t.isOn(id)).toBe(false)
    const prompt = t.sessions.at(-1)!.prompt
    expect(prompt).toContain(PARTLY_APPROVED_PROMPT)
    expect(prompt).toContain('Approved: steps 1 and 3.')
    expect(prompt).toContain('Sent back: step 2.')
    expect(prompt).toContain('Keep the existing toggle component')
    expect(t.sessions.at(-1)!.options.instructions).toContain('(skipped) — Sent back: Keep the existing toggle component')
  })

  it('each step says what it is now, not what a click does: its switch, plus "Sent back" on a step sent back', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'choose')
    await t.panel(id)
    await t.panelAction(id, { name: 'toggleStep', value: 2 })
    const view = await t.panel(id)
    const rows = rowsOf(view)
    // An on switch says approved; only a step sent back gets a word too, never a badge that looks like a button.
    expect(rows.map((r) => r.detail)).toEqual([undefined, undefined, 'Sent back'])
    expect(rows.flatMap((r) => r.badges ?? [])).toEqual([])
    // The row itself doesn't act; its switch does (Tab reaches it, Space flips it), named for screen readers, with a
    // hint saying what flipping it does.
    expect(rows.every((r) => r.action === undefined)).toBe(true)
    expect(rows.map((r) => r.button?.label)).toEqual(['Approve step 1', 'Approve step 2', 'Approve step 3'])
    expect(rows.map((r) => r.button?.hint)).toEqual(['Turn off to send it back', 'Turn off to send it back', 'Turn on to approve it again'])
    expect(textOf(view)).toContain('Turn a step off to send it back.')
    // Flipped back on, it's approved again.
    await t.panelAction(id, { name: 'toggleStep', value: 2 })
    expect(rowsOf(await t.panel(id)).map((r) => r.detail)).toEqual([undefined, undefined, undefined])
  })

  it('refuses to send every step back, and keeps the plan waiting', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'choose')
    for (const i of [0, 1, 2]) await t.panelAction(id, { name: 'toggleStep', value: i })
    const seen: CoreMessage[] = []
    t.core.onMessage((m) => seen.push(m))
    await t.panelAction(id, { name: 'approveSome', value: { note: '' } })
    await until(() => seen.some((m) => JSON.stringify(m).includes('Keep at least one step to approve, or cancel the plan.')))
    expect(t.stored(id)?.status).toBe('proposed')
    expect(t.chatOf(id).waits).toHaveLength(1)
  })

  it('with nothing sent back it approves the whole plan, and Back leaves it waiting', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'choose')
    await t.panelAction(id, { name: 'stopChoosing' })
    expect(textOf(await t.panel(id))).not.toContain('Send back')
    expect(t.chatOf(id).waits).toHaveLength(1)
    t.answer(id, 'choose')
    const before = t.sessions.length
    await t.panelAction(id, { name: 'approveSome', value: { note: '' } })
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect(t.stored(id)?.steps.every((s) => s.status === 'todo')).toBe(true)
    expect(t.sessions.at(-1)!.prompt).not.toContain('Sent back')
  })

  it('words the step numbers for one, two and more', () => {
    expect(partlyApprovedText('P', [1, 2, 4], [3], '')).toBe('P\n\nApproved: steps 1, 2 and 4.\nSent back: step 3.')
    expect(partlyApprovedText('P', [2], [1, 3], 'n')).toBe('P\n\nApproved: step 2.\nSent back: steps 1 and 3.\nThe user\'s note on them: n')
  })
})
