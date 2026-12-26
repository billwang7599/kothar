import { describe, expect, it } from 'vitest'
import type { CoreMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { PARTLY_APPROVED_PROMPT, partlyApprovedText } from './index.ts'
import { PLAN, start, stepsOf, textOf } from './plan-test-kit.ts'

async function waitingPlan() {
  const t = await start()
  const id = t.create('Space')
  t.flip(id, true)
  t.send(id, 'Add dark mode', t.submit(PLAN))
  await t.waiting(id)
  return { t, id }
}

const formOf = (view: unknown): { submit: { label: string; action: string } } | undefined =>
  Array.isArray(view)
    ? view.map(formOf).find(Boolean)
    : view && typeof view === 'object'
      ? (view as { type?: string }).type === 'form'
        ? (view as never)
        : Object.values(view).map(formOf).find(Boolean)
      : undefined

describe('searching for a plan', () => {
  it('finds the card by its goal and steps, as edited, and no longer once another plan replaces it', async () => {
    const { t, id } = await waitingPlan()
    const find = async (query: string) => {
      // Each search comes on its own, as a window's does.
      await Promise.resolve()
      t.handle({ type: 'search', id: 1, query })
      const found = t.replies.findLast((m) => m.type === 'search.results')
      return found?.type === 'search.results' ? found.hits.map((h) => [h.chatId, h.kind, h.entry]) : []
    }
    const card = () => t.chatOf(id).entries.findLastIndex((e) => e.type === 'extension.note' && !!e.view)
    const first = card()
    expect(await find('theme on LOAD')).toEqual([[id, 'card', first]])
    const plan = t.stored(id)!
    t.host().chatStorage(id).write('plan.json', JSON.stringify({ ...plan, steps: [{ text: 'Paint the lighthouse', status: 'todo' }] }))
    expect(await find('lighthouse')).toEqual([[id, 'card', first]])
    expect(await find('theme on load')).toEqual([])
    t.host().chatStorage(id).write('plan.json', JSON.stringify({ ...plan, createdAt: '2030-01-01T00:00:00.000Z' }))
    expect(await find('theme on load')).toEqual([])
  })
})

describe('approving a plan one step at a time', () => {
  it('Choose steps on the bar keeps the plan waiting and lists each step to approve or send back', async () => {
    const { t, id } = await waitingPlan()
    t.answer(id, 'choose')
    const view = await t.panel(id)
    expect(textOf(view)).toContain('Choose steps')
    expect(stepsOf(view).map((r) => r.text)).toEqual(['1. Add a theme setting', '2. Draw the switch', '3. Apply the theme on load'])
    expect(stepsOf(view)[1]!.button).toMatchObject({ action: { name: 'toggleStep', value: 1 }, switch: true, pressed: true })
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
    expect(stepsOf(view).map((r) => r.text.includes('Sent back'))).toEqual([false, true, false])
    expect(stepsOf(view).map((r) => r.button?.pressed)).toEqual([true, false, true])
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
    const rows = stepsOf(view)
    // An on switch says approved; only a step sent back gets a word too.
    expect(rows.map((r) => r.text.includes('Sent back'))).toEqual([false, false, true])
    // Only its switch acts (Tab reaches it, Space flips it), named for screen readers, with a hint saying what flipping
    // it does.
    expect(rows.map((r) => r.button?.label)).toEqual(['Approve step 1', 'Approve step 2', 'Approve step 3'])
    expect(rows.map((r) => r.button?.hint)).toEqual(['Turn off to send it back', 'Turn off to send it back', 'Turn on to approve it again'])
    expect(textOf(view)).toContain('Turn a step off to send it back.')
    // Flipped back on, it's approved again.
    await t.panelAction(id, { name: 'toggleStep', value: 2 })
    expect(stepsOf(await t.panel(id)).some((r) => r.text.includes('Sent back'))).toBe(false)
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
