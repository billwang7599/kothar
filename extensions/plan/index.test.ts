import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Extension, ExtensionView } from '@kothar/extension-api'
import type { CoreMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import plan, { APPROVED_PROMPT, CARD, DAMAGED_TEXT, PLAN_FILE, POPUP, parsePlan, type Plan, planFrom, planMarkdown, READ_ONLY_REASON } from './index.ts'
import { type Agent, PLAN, TRIES, buttonsOf, start, textOf } from './plan-test-kit.ts'

describe('Plan', () => {
  it('is on by default, with its two settings', () => {
    expect(plan.enabledByDefault).toBe(true)
    expect(plan.settings?.map((s) => [s.key, s.type === 'boolean' && s.default])).toEqual([['showToggle', true], ['requireTests', true]])
  })

  it('keeps Plan first per chat, off to begin with, without leaking to other chats', async () => {
    const t = await start()
    const a = t.create('A')
    const b = t.create('B')
    expect(t.isOn(a)).toBe(false)
    t.flip(a, true)
    expect(t.isOn(a)).toBe(true)
    expect(t.isOn(b)).toBe(false)
    t.send(b)
    await t.settled(b)
    expect(t.sessions.at(-1)!.options.readOnly).toBeUndefined()
  })

  it('makes a Plan first turn read only: edits and changing commands refused, reads allowed, nothing writable', async () => {
    const t = await start({ steps: TRIES })
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id)
    await t.settled(id)
    expect(t.resolved(id)).toEqual([false, false, true])
    const outputs = t.chatOf(id).entries.flatMap((e) => (e.type === 'tool.completed' ? [e.output] : []))
    expect(outputs.slice(0, 2)).toEqual([READ_ONLY_REASON, READ_ONLY_REASON])
    const { options } = t.sessions.at(-1)!
    expect(options.readOnly).toBe(true)
    expect(options.sandbox?.writable).toEqual([])
    expect(options.instructions).toContain('Plan first is on')
  })

  it('stays read only even when another extension allows everything', async () => {
    const allowAll: Extension = { id: 'yes', name: 'Yes', description: '', enabledByDefault: true, onPermissionRequested: () => ({ allow: true }) }
    const t = await start({ steps: TRIES, extensions: [allowAll] })
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id)
    await t.settled(id)
    expect(t.resolved(id)).toEqual([false, false, true])
  })

  it('plans on the Planning model list when it has models, and on the chat’s own otherwise', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id)
    await t.settled(id)
    expect(t.sessions.at(-1)!.engine).toBe('alpha')
    t.handle({ type: 'models.setList', role: 'planning', models: [{ engine: 'beta', model: 'fake-large' }] })
    t.flip(id, true)
    t.send(id)
    await t.settled(id)
    expect(t.sessions.at(-1)).toMatchObject({ engine: 'beta', options: { model: 'fake-large' } })
    expect(t.chatOf(id).engine).toBe('alpha')
  })

  it('shows the plan in full on a card in the chat, with its choices under it, and the bar points to it', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    const [wait] = t.chatOf(id).waits!
    // The bar is short: the goal, the steps and the choices are on the card.
    expect(wait!.text).toBe('Plan ready')
    // Its one button goes to the card, from the bar and from Home; the choices show once, on the card under the steps.
    expect(wait!.buttons.map((b) => [b.id, b.label, !!b.primary, !!b.closes, !!b.inbox])).toEqual([
      ['show', 'Show plan', true, false, false],
    ])
    expect(t.stored(id)).toMatchObject({ status: 'proposed', steps: [{ text: 'Add a theme setting', status: 'todo' }, {}, {}] })
    expect(t.cardKey(id)).toBe(t.stored(id)!.createdAt)
    const card = await t.card(id)
    const words = textOf(card)
    for (const part of [PLAN.goal, ...PLAN.steps, ...PLAN.files, ...PLAN.risks, PLAN.tests, 'Waiting for you']) expect(words).toContain(part)
    // Approve, Edit, Choose steps and Cancel, in that order, last in the card: under the plan.
    const last = (card as { children: ExtensionView[] }).children.at(-1)!
    expect(buttonsOf(last)).toEqual(['Approve', 'Edit', 'Choose steps', 'Cancel'])
    expect(JSON.stringify(last)).toContain('Cancel this plan?')
    // Show plan opens the chat at the card's note in the log (the UI loads older history back to it and highlights
    // it), and keeps the plan waiting.
    const entry = t.chatOf(id).entries.findLastIndex((e) => e.type === 'extension.note' && e.view?.id === CARD)
    const before = t.replies.length
    t.answerBar(id, 'show')
    expect(t.replies.slice(before)).toContainEqual(expect.objectContaining({ type: 'extension.chat.open', chatId: id, extension: 'plan', entry }))
    expect(t.chatOf(id).status).toBe('waiting')
  })

  it('the Plan tab counts as empty until the chat has a plan', async () => {
    const t = await start()
    const id = t.create('Space')
    const empty = () => {
      const last = t.replies.findLast((m) => m.type === 'chat.extensions' && m.chatId === id)
      return last?.type === 'chat.extensions' ? last.panels.find((p) => p.extension === 'plan' && !p.placement)?.empty : undefined
    }
    t.handle({ type: 'context.get', chatId: id })
    expect(empty()).toBe(true)
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    t.replies.length = 0
    expect(empty()).toBeUndefined()
  })

  it('Edit and Choose steps open their forms in place of the plan on its card, still waiting', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    await t.answer(id, 'edit')
    expect(textOf(await t.card(id))).toContain('Edit plan')
    await t.cardAction(id, { name: 'stopEditing' })
    await t.answer(id, 'choose')
    expect(textOf(await t.card(id))).toContain('Choose steps')
    expect(buttonsOf(await t.card(id))).not.toContain('Cancel')
    await t.cardAction(id, { name: 'stopChoosing' })
    expect(buttonsOf(await t.card(id))).toEqual(['Approve', 'Edit', 'Choose steps', 'Cancel'])
    expect(t.chatOf(id).status).toBe('waiting')
  })

  it('a waiting plan’s files, risks and tests are flat folds in its card, with only its risks open: the choices stay in view', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit(PLAN))
    await t.waiting(id)
    const folds: { type: string; title?: string; open?: boolean }[] = []
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(walk)
      if (!v || typeof v !== 'object') return
      const node = v as { type?: string; title?: string; open?: boolean }
      if (node.type === 'card' || node.type === 'section') folds.push({ type: node.type, title: node.title, open: node.open ?? true })
      Object.values(v).forEach(walk)
    }
    walk(await t.card(id))
    expect(folds).toEqual([
      { type: 'section', title: 'Files (2)', open: false },
      { type: 'section', title: 'Risks (1)', open: true },
      { type: 'section', title: 'Tests', open: false },
    ])
  })

  it('writing back to a waiting plan, when the agent only answers, leaves the plan waiting with its bar again', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    // The user asks about the plan instead of answering it; the agent replies but hands in nothing new.
    t.send(id, 'Why a setting and not a media query?')
    await until(() => t.sessions.length === 2 && t.chatOf(id).status !== 'running')
    expect(t.stored(id)).toMatchObject({ status: 'proposed' })
    // Still waiting, as its card says: the Inbox and the sidebar go on showing it.
    expect(t.chatOf(id).status).toBe('waiting')
    expect(t.chatOf(id).waits!.map((w) => w.text)).toEqual(['Plan ready'])
  })

  it('an approved plan’s card keeps its status and progress, without the choices', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    t.answer(id, 'approve')
    await t.settled(id)
    const card = await t.card(id)
    expect(textOf(card)).toContain('Approved')
    expect(textOf(card)).toContain('Add a theme setting')
    expect(buttonsOf(card)).toEqual(['Open plan'])
    // A cancelled one says so too.
    t.flip(id, true)
    const first = t.cardKey(id)!
    t.send(id, 'Add dark mode', t.submit({ ...PLAN, goal: 'Another plan' }))
    await t.waiting(id)
    expect(textOf(await t.card(id))).toContain('Another plan')
    expect(textOf(await t.card(id, first))).toBe(textOf({ type: 'text', text: 'A newer plan replaced this one.', tone: 'muted', small: true }))
    t.answer(id, 'cancel')
    await t.settled(id)
    const cancelled = await t.card(id)
    expect(textOf(cancelled)).toContain('Cancelled')
    expect(buttonsOf(cancelled)).toEqual(['Open plan'])
  })

  it('is one-shot: the message takes it, the composer goes back to no mode, and the turn stays read only', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    // While the turn runs, the composer already shows no mode, and the plan can still be handed in.
    let composer: boolean | undefined
    t.send(id, 'Add dark mode', async (chatId, h) => {
      composer = t.isOn(chatId)
      await h.callTool(chatId, 'submit_plan', PLAN)
    })
    await t.waiting(id)
    expect(composer).toBe(false)
    expect(t.stored(id)?.status).toBe('proposed')
    t.answer(id, 'cancel')
    await t.settled(id)
    expect(t.sessions.at(-1)!.options.readOnly).toBe(true)
    t.send(id, 'Now something else')
    await t.settled(id)
    expect(t.sessions.at(-1)!.options.readOnly).toBeUndefined()
  })

  it('a message written back about a waiting plan plans again, and can hand in a revised plan', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    expect(t.isOn(id)).toBe(false)
    t.send(id, 'Also cover the sidebar', t.submit({ ...PLAN, goal: 'Dark mode, sidebar too' }))
    await t.waiting(id)
    expect(t.sessions.at(-1)!.options.readOnly).toBe(true)
    expect(t.stored(id)).toMatchObject({ status: 'proposed', goal: 'Dark mode, sidebar too' })
  })

  it('Approve turns Plan first off and carries on with usual permissions and the plan in the instructions', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    const before = t.sessions.length
    t.answer(id, 'approve')
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect(t.isOn(id)).toBe(false)
    const session = t.sessions.at(-1)!
    expect(session.options.readOnly).toBeUndefined()
    expect(session.options.sandbox?.writable.length).toBeGreaterThan(0)
    expect(session.options.instructions).toContain('The user approved this plan')
    expect(session.options.instructions).toContain('1. [ ] Add a theme setting')
    expect(session.prompt).toContain(APPROVED_PROMPT)
    expect(t.stored(id)?.status).toBe('approved')
    expect(t.chatOf(id).waits ?? []).toEqual([])
  })

  it('the plan’s card waits for the user until it’s approved, so it’s drawn as an approval is', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    expect(await t.cardWaits(id)).toBe(true)
    // A card for a plan that was replaced asks nothing.
    expect(await t.cardWaits(id, 'an-older-plan')).toBe(false)
    const before = t.sessions.length
    t.answer(id, 'approve')
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect(await t.cardWaits(id)).toBe(false)
    expect(t.isOn(id)).toBe(false)
    const session = t.sessions.at(-1)!
    expect(session.options.readOnly).toBeUndefined()
    expect(session.options.instructions).toContain('The user approved this plan')
    expect(session.prompt).toContain(APPROVED_PROMPT)
    expect(t.stored(id)?.status).toBe('approved')
    expect(t.chatOf(id).waits ?? []).toEqual([])
    // The card in the chat shows it approved, without its choices.
    const card = await t.card(id)
    expect(textOf(card)).toContain('Approved')
    expect(buttonsOf(card)).toEqual(['Open plan'])
  })

  // The user quits (or the Mac restarts) with a plan waiting: next start, the chat still waits on it, so the Inbox lists
  // it and the space keeps its waiting dot, as the card still says Waiting for you. Approve then works as before.
  it('a plan waiting for the user still waits after a restart: in the Inbox, with its dot, and Approve works', async () => {
    const first = await start()
    const id = first.create('Space')
    first.flip(id, true)
    first.send(id, 'Add dark mode', first.submit())
    await first.waiting(id)
    await first.close()
    expect(existsSync(join(first.garage, 'chats', id, 'held.json'))).toBe(true)

    const t = await start({ garage: first.garage })
    await t.waiting(id)
    // What the Inbox and the sidebar's dot read: the chat waits on Plan's own wait, which isn't one that goes on by itself.
    const [wait] = t.chatOf(id).waits!
    expect(wait).toMatchObject({ extension: 'plan', text: 'Plan ready' })
    expect(wait!.goesOn).toBeFalsy()
    expect(wait!.buttons.map((b) => b.id)).toEqual(['show'])
    expect(t.stored(id)?.status).toBe('proposed')
    expect(textOf(await t.card(id))).toContain('Waiting for you')

    const before = t.sessions.length
    t.answer(id, 'approve')
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect(t.stored(id)?.status).toBe('approved')
    expect(t.chatOf(id).waits ?? []).toEqual([])
    expect(existsSync(join(t.garage, 'chats', id, 'held.json'))).toBe(false)
  })

  // 0.6.3 kept an Approve for Home with the wait: after an update it opens the plan, never approves it unseen.
  it('the Approve a wait kept from 0.6.3 still has opens the plan instead of approving it', async () => {
    const first = await start()
    const id = first.create('Space')
    first.flip(id, true)
    first.send(id, 'Add dark mode', first.submit())
    await first.waiting(id)
    await first.close()
    const file = join(first.garage, 'chats', id, 'held.json')
    const held = JSON.parse(readFileSync(file, 'utf8'))
    held.waits.plan.buttons.push({ id: 'approve', label: 'Approve', primary: true, inbox: true })
    writeFileSync(file, JSON.stringify(held))

    const t = await start({ garage: first.garage })
    await t.waiting(id)
    expect(t.chatOf(id).waits![0]!.buttons.map((b) => b.id)).toEqual(['show', 'approve'])
    t.answerBar(id, 'approve')
    await until(() => t.replies.some((m) => m.type === 'extension.chat.open' && m.chatId === id))
    expect(t.stored(id)?.status).toBe('proposed')
    expect(t.chatOf(id).status).toBe('waiting')
  })

  // A crash or a full disk cut plan.json short while Kothar was closed: the card, the tab, the Inbox and the sidebar all
  // agree no plan waits, the card and the tab say the file couldn't be read (not that it was cleared), and the damaged
  // file stays as it was, copied aside before a new plan takes its place.
  it('a damaged plan.json after a restart: no wait anywhere, a lasting note on the card and tab, and the file kept', async () => {
    const first = await start()
    const id = first.create('Space')
    first.flip(id, true)
    first.send(id, 'Add dark mode', first.submit())
    await first.waiting(id)
    await first.close()
    const file = join(first.garage, 'chats', id, PLAN_FILE)
    const cut = readFileSync(file, 'utf8').slice(0, 120)
    writeFileSync(file, cut)

    const t = await start({ garage: first.garage })
    await until(() => (t.chatOf(id).waits ?? []).length === 0 && t.chatOf(id).status === 'idle')
    expect(await t.card(id)).toMatchObject({ type: 'text', text: DAMAGED_TEXT, tone: 'muted' })
    expect(textOf(await t.panel(id))).toContain('Plan couldn’t be read')
    expect(readFileSync(file, 'utf8')).toBe(cut)

    // A new plan handed in replaces it, but the damaged one is copied aside first, never lost.
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    expect(t.stored(id)?.status).toBe('proposed')
    const aside = readdirSync(join(t.garage, 'chats', id)).filter((name) => name.startsWith('plan.damaged-'))
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(t.garage, 'chats', id, aside[0]!), 'utf8')).toBe(cut)
  })

  it('Cancel drops the plan, and the chat plans no more', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    t.answer(id, 'cancel')
    await t.settled(id)
    expect(t.isOn(id)).toBe(false)
    expect(t.stored(id)?.status).toBe('cancelled')
    expect(t.chatOf(id).waits ?? []).toEqual([])
    t.send(id, 'Something else')
    await t.settled(id)
    expect(t.sessions.at(-1)!.options.readOnly).toBeUndefined()
  })

  it('saving the form with an empty goal shows the error under Goal, keeping the form, with no notice', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    t.answer(id, 'edit')
    const seen: CoreMessage[] = []
    t.core.onMessage((m) => seen.push(m))
    await t.panelAction(id, { name: 'save', value: { goal: '  ', steps: 'One', files: '', risks: '', tests: 'A test' } })
    await until(() => seen.some((m) => m.type === 'extension.panel' && m.chatId === id))
    const drawn = seen.findLast((m) => m.type === 'extension.panel' && m.chatId === id)
    const form = JSON.stringify(drawn?.type === 'extension.panel' ? drawn.view : undefined)
    expect(form).toContain('"name":"goal","label":"Goal"')
    expect(form).toMatch(/"name":"goal"[^}]*"error":"A plan needs a goal/)
    expect(seen.some((m) => m.type === 'error')).toBe(false)
    expect(t.stored(id)?.status).toBe('proposed')
  })

  it('with no plan, the tab says so in one line, with the + menu, the one switch for Plan first, on hover', async () => {
    const t = await start()
    const id = t.create('Space')
    const empty = await t.panel(id)
    expect(empty).toEqual({ type: 'text', text: 'No plan yet', tone: 'muted', small: true, hint: expect.stringContaining('+ menu') })
  })

  it('a title keeps its weight when the plan is approved, and shows code without its backticks', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit({ ...PLAN, goal: 'Draw `Switch` in Settings' }))
    await t.waiting(id)
    const title = { type: 'heading', text: 'Draw Switch in Settings' }
    expect((await t.card(id)) as { children: unknown[] }).toMatchObject({ children: expect.arrayContaining([title]) })
    const before = t.sessions.length
    t.answer(id, 'approve')
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect((await t.card(id)) as { children: unknown[] }).toMatchObject({ children: expect.arrayContaining([title]) })
  })

  it('turns away a plan without a tests step, unless that setting is off', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    let error = ''
    t.send(id, 'Go', (chatId, h) => h.callTool(chatId, 'submit_plan', { ...PLAN, tests: '' }).catch((e: Error) => void (error = e.message)))
    await t.settled(id)
    expect(error).toContain('tests step')
    expect(t.stored(id)).toBeUndefined()
    t.handle({ type: 'extension.setValue', extensionId: 'plan', key: 'requireTests', value: false })
    t.flip(id, true)
    t.send(id, 'Go', t.submit({ ...PLAN, tests: '' }))
    await t.waiting(id)
    expect(t.stored(id)?.tests).toBe('')
  })

  it('ticks steps with update_plan_step, and the tab shows progress', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    const before = t.sessions.length
    // The approved turn ticks two steps.
    const tick: Agent = async (chatId, h) => {
      await h.callTool(chatId, 'update_plan_step', { step: 1, status: 'done', note: 'Added theme to settings.json' })
      await h.callTool(chatId, 'update_plan_step', { step: 3, status: 'skipped', note: 'Already applied at load' })
    }
    t.queueAgent(tick)
    t.answer(id, 'approve')
    await until(() => t.sessions.length > before)
    await t.settled(id)
    expect(t.stored(id)!.steps.map((s) => s.status)).toEqual(['done', 'todo', 'skipped'])
    const shown = textOf(await t.panel(id, POPUP))
    expect(shown).toContain('1 done, 1 skipped, 1 to go')
    expect(shown).toContain('Added theme to settings.json')
    expect(shown).toContain('Skipped')
    // The tab keeps it to a count.
    expect(textOf(await t.panel(id))).toContain('2 of 3 done')
  })

  it('read_plan gives the plan back in a later session, after the conversation was summarised away', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    t.answer(id, 'approve')
    await t.settled(id)
    let read = ''
    t.send(id, 'Where were we?', async (chatId, h) => void (read = String(await h.callTool(chatId, 'read_plan', {}))))
    await t.settled(id)
    expect(read).toBe(planMarkdown(t.stored(id)!))
    expect(read).toContain('# Plan: Add a dark mode switch to Settings')
  })

  it('gives a worker its lead’s approved plan, and lets it tick the lead’s steps', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    t.answer(id, 'approve')
    await t.settled(id)
    const worker = t.host().createChat({ name: 'Step 2', parentId: id })
    t.host().send(worker.id, 'Do step 2')
    t.queueAgent((chatId, h) => h.callTool(chatId, 'update_plan_step', { step: 2, status: 'done' }))
    await until(() => t.stored(id)!.steps[1]!.status === 'done')
    const session = t.sessions.find((s) => s.prompt.includes('Do step 2'))
    expect(session?.options.instructions).toContain('Your lead is working through this approved plan')
  })

  it('without Show Plan first toggle, the chip goes; Plan itself has no switch', async () => {
    const t = await start()
    const id = t.create('Space')
    expect(t.toggles(id)?.some((x) => x.extension === 'plan')).toBe(true)
    t.handle({ type: 'extension.setValue', extensionId: 'plan', key: 'showToggle', value: false })
    expect(t.toggles(id)?.some((x) => x.extension === 'plan')).toBe(false)
    t.handle({ type: 'extension.setValue', extensionId: 'plan', key: 'showToggle', value: true })
    expect(() => t.handle({ type: 'extension.setEnabled', extensionId: 'plan', enabled: false })).toThrow("can't be turned off")
    expect(t.toggles(id)?.some((x) => x.extension === 'plan')).toBe(true)
  })

  it('removes the plan with its chat', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', t.submit())
    await t.waiting(id)
    t.answer(id, 'cancel')
    await t.settled(id)
    const file = join(t.host().chatStorage(id).dir, PLAN_FILE)
    expect(existsSync(file)).toBe(true)
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: id })
    await until(() => !existsSync(file))
  })
})

describe('planFrom', () => {
  const now = new Date('2026-11-12T10:00:00Z')
  it('needs a goal and steps, and cleans list marks off lines', () => {
    expect(planFrom({ steps: ['a'], tests: 'x' }, { requireTests: true, now })).toEqual({ error: expect.stringContaining('goal'), field: 'goal' })
    expect(planFrom({ goal: 'g', steps: [], tests: 'x' }, { requireTests: true, now })).toEqual({ error: expect.stringContaining('step'), field: 'steps' })
    const made = planFrom({ goal: 'g', steps: '1. one\n- two\n\n[ ] three', tests: 'x' }, { requireTests: true, now })
    expect('error' in made ? [] : made.steps.map((s) => s.text)).toEqual(['one', 'two', 'three'])
  })

  it('keeps the ticks of steps it keeps when edited', () => {
    const before = planFrom({ goal: 'g', steps: ['one', 'two'], tests: 'x' }, { requireTests: true, now })
    if ('error' in before) throw new Error(before.error)
    before.steps[0] = { text: 'one', status: 'done', note: 'ok' }
    const after = planFrom({ goal: 'g', steps: 'zero\none', tests: 'x' }, { requireTests: true, now, before })
    expect('error' in after ? [] : after.steps).toEqual([{ text: 'zero', status: 'todo' }, { text: 'one', status: 'done', note: 'ok' }])
  })

  // What Save sends when nothing was changed in the form: its steps, one per line.
  const saved = (before: Plan) => {
    const after = planFrom({ ...before, steps: before.steps.map((step) => step.text).join('\n') }, { requireTests: true, now, before })
    if ('error' in after) throw new Error(after.error)
    return after.steps
  }

  it('keeps each tick of steps with the same words, in order', () => {
    const before = planFrom({ goal: 'g', steps: ['test', 'change', 'test'], tests: 'x' }, { requireTests: true, now })
    if ('error' in before) throw new Error(before.error)
    before.steps[0]!.status = 'done'
    expect(saved(before)).toEqual(before.steps)
  })

  it('puts a step of several lines on one, so it stays one step with its tick, also in a plan saved before', () => {
    const made = planFrom({ goal: 'g', steps: ['Change the page\n  and its test', 'Ship'], tests: 'x' }, { requireTests: true, now })
    if ('error' in made) throw new Error(made.error)
    expect(made.steps.map((step) => step.text)).toEqual(['Change the page and its test', 'Ship'])
    const older = { ...made, steps: [{ text: 'Change the page\nand its test', status: 'done' }, { text: 'Ship', status: 'todo' }] }
    const before = parsePlan(JSON.stringify(older))!
    expect(saved(before)).toEqual([{ text: 'Change the page and its test', status: 'done' }, { text: 'Ship', status: 'todo' }])
  })
})
