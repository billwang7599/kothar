import { expect, test } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { withFormError } from './panels.ts'

const form = (action: string): ExtensionView => ({
  type: 'form',
  fields: [
    { name: 'goal', label: 'Goal' },
    { name: 'tests', label: 'Tests' },
  ],
  submit: { label: 'Save', action },
})

const view: ExtensionView = {
  type: 'split',
  side: { type: 'stack', children: [form('rename')] },
  main: { type: 'section', title: 'Edit', children: [{ type: 'card', title: 'Plan', children: [form('save')] }] },
}

test('a failed submit goes under the field the error names, in the form that sent it', () => {
  const { view: shown, placed } = withFormError(view, { action: 'save', message: 'A plan needs a goal.', field: 'goal' })
  expect(placed).toBe(true)
  const text = JSON.stringify(shown)
  expect(text).toContain('{"name":"goal","label":"Goal","error":"A plan needs a goal."}')
  expect(text.match(/"error"/g)).toHaveLength(1)
})

test('without a known field it is the form’s own error', () => {
  for (const field of [undefined, 'nope']) {
    const { view: shown } = withFormError(view, { action: 'save', message: 'Couldn’t save.', field })
    const text = JSON.stringify(shown)
    expect(text).toContain('"submit":{"label":"Save","action":"save"},"error":"Couldn’t save."')
  }
})

test('when no form sends the action, nothing is placed', () => {
  const { view: shown, placed } = withFormError(view, { action: 'delete', message: 'Gone.' })
  expect(placed).toBe(false)
  expect(shown).toEqual(view)
})
