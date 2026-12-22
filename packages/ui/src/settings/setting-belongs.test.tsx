// @vitest-environment jsdom
// A setting's checkboxes (ExtensionSetting.under) and prompt (ExtensionPrompt.setting) drawn in its row, as Memory's
// Notice rules draws its kinds and "What counts as a rule" (folded behind "Edit what counts as a rule…"); and a
// setting's hint on its description.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { PartPage } from './parts.tsx'
import type { PageProps } from './types.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const RULE = 'Pin: standing rules and preferences.'

const memory = (values: Record<string, boolean | string>): ExtensionInfo => ({
  id: 'memory',
  name: 'Memory',
  description: 'Every chat remembers its whole conversation.',
  enabled: true,
  settings: [
    { key: 'mode', label: 'Older messages', type: 'select', options: [{ value: 'tree', label: 'Summary tree' }], default: 'tree' },
    {
      key: 'learnedNotice',
      label: 'Notice rules in new messages',
      description: 'After each turn, one small model call on your own login reads your new messages and pins the rules it finds.',
      hint: 'It’s off for new installs because it spends your usage after every turn.',
      type: 'boolean',
      default: false,
    },
    { key: 'noticeRules', label: 'Rules and preferences', under: 'learnedNotice', type: 'boolean', default: true },
    { key: 'noticeCorrections', label: 'Corrections', under: 'learnedNotice', type: 'boolean', default: true },
    { key: 'noticeFacts', label: 'Facts about you and the project', under: 'learnedNotice', type: 'boolean', default: true },
  ],
  values: { mode: 'tree', noticeRules: true, noticeCorrections: true, noticeFacts: true, ...values },
  prompts: [
    { id: 'tree', label: 'How to read the memory', where: 'instructions', default: 'Read it.', text: 'Read it.' },
    {
      id: 'learned-notice',
      label: 'What counts as a rule',
      where: 'background',
      setting: 'learnedNotice',
      description: 'Sent after each turn to the model that writes memory summaries.',
      default: RULE,
      text: RULE,
    },
  ],
})

function page(extension: ExtensionInfo, sent: ClientMessage[] = []) {
  // Memory is part of Kothar, on a page of its own (Settings → Memory).
  const props = { extensions: [extension], connected: true, send: (m: ClientMessage) => sent.push(m) } as unknown as PageProps
  show(<PartPage page="memory" {...props} />)
  return sent
}

function show(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const box = (label: string) =>
  [...container.querySelectorAll('label')].find((l) => l.textContent === label)?.querySelector<HTMLInputElement>('input[type="checkbox"]')
const ruleBox = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="What counts as a rule"]')
const advancedRule = () => [...container.querySelectorAll('section[aria-label="Prompts"] textarea')].find((t) => t.getAttribute('aria-label') === 'What counts as a rule')

describe('a switch with checkboxes and a prompt of its own', () => {
  test('off: only the switch, its cost inline; the kinds and the rule are hidden, and not under Advanced either', () => {
    page(memory({ learnedNotice: false }))
    expect(container.textContent).toContain('one small model call on your own login')
    expect(container.querySelector('[role="switch"][aria-label="Notice rules in new messages"]')?.getAttribute('aria-checked')).toBe('false')
    expect(box('Corrections')).toBeUndefined()
    expect(ruleBox()).toBeNull()
    expect(advancedRule()).toBeUndefined()
    // The kinds aren't drawn as rows of their own.
    expect(container.querySelector('[role="switch"][aria-label="Corrections"]')).toBeNull()
  })

  test('on: the kinds as checkboxes and the rule, editable, right under the switch', () => {
    const sent = page(memory({ learnedNotice: true }))
    expect(box('Rules and preferences')?.checked).toBe(true)
    expect(box('Facts about you and the project')?.checked).toBe(true)
    expect(ruleBox()?.value).toBe(RULE)
    // In the switch's own row, after the switch.
    const row = container.querySelector('[role="switch"][aria-label="Notice rules in new messages"]')!.closest('[id]')!
    expect(row.contains(ruleBox())).toBe(true)
    expect(row.contains(box('Corrections')!)).toBe(true)
    expect(advancedRule()).toBeUndefined()
    // Folded by default behind one quiet line; where it's sent is the hint under it, not a label off to the right.
    const fold = ruleBox()!.closest('details')!
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toBe('Edit what counts as a rule…')
    expect(container.textContent).not.toContain('To a model it calls on its own')
    expect(fold.textContent).toContain('Sent after each turn to the model that writes memory summaries.')
    act(() => fold.querySelector('summary')!.click())
    expect(fold.open).toBe(true)

    act(() => box('Facts about you and the project')!.click())
    expect(sent.at(-1)).toEqual({ type: 'extension.setValue', extensionId: 'memory', key: 'noticeFacts', value: false })
  })

  test('an edited rule shows Edited and resets to the default', () => {
    const extension = memory({ learnedNotice: true })
    extension.prompts![1] = { ...extension.prompts![1]!, text: 'Only git rules.', edited: true }
    const sent = page(extension)
    expect(ruleBox()?.value).toBe('Only git rules.')
    // Folded, the line says it's edited.
    expect(ruleBox()!.closest('details')!.querySelector('summary')!.textContent).toBe('Edit what counts as a rule…Edited')
    const reset = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Reset to default')!
    act(() => reset.click())
    expect(sent.at(-1)).toEqual({ type: 'extension.prompt.set', extensionId: 'memory', promptId: 'learned-notice' })
  })

  test('nothing ticked says so', () => {
    page(memory({ learnedNotice: true, noticeRules: false, noticeCorrections: false, noticeFacts: false }))
    expect(container.textContent).toContain('Nothing is ticked, so nothing is noticed.')
  })

  test('the description is one line; the rest and the hint are under a focusable ⓘ', () => {
    page(memory({ learnedNotice: false }))
    const row = [...container.querySelectorAll('[data-row-name]')].find((r) => r.textContent?.includes('Notice rules'))!
    expect(row.querySelector('[data-row-description]')!.textContent).toBe(
      'After each turn, one small model call on your own login reads your new messages and pins the rules it finds.',
    )
    const more = row.querySelector<HTMLButtonElement>('button[data-row-more]')
    expect(more).not.toBeNull()
    expect(more!.tabIndex).toBe(0)
  })
})
