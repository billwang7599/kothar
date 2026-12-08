import { expect, test } from 'vitest'
import { editMenu } from './context-menu.ts'

const flags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canUndo: true, canRedo: true, canDelete: true, canEditRichly: false }
const spell = () => {
  const done: string[] = []
  return { done, actions: { replace: (w: string) => done.push(`replace ${w}`), learn: (w: string) => done.push(`learn ${w}`) } }
}

test('a misspelled word gets its suggestions, Add to Dictionary, then the edit items', () => {
  const { done, actions } = spell()
  const menu = editMenu({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'ten', 'tea'], editFlags: flags }, actions)!
  expect(menu.map((i) => i.label ?? i.role ?? i.type)).toEqual(['the', 'ten', 'tea', 'separator', 'Add to Dictionary', 'separator', 'cut', 'copy', 'paste', 'separator', 'selectAll'])
  menu[0]!.click!(undefined as never, undefined, undefined as never)
  menu[4]!.click!(undefined as never, undefined, undefined as never)
  expect(done).toEqual(['replace the', 'learn teh'])
})

test('a misspelled word with no guesses says so, and can still be added', () => {
  const menu = editMenu({ isEditable: true, misspelledWord: 'kothar', dictionarySuggestions: [], editFlags: flags }, spell().actions)!
  expect(menu[0]).toEqual({ label: 'No Guesses Found', enabled: false })
  expect(menu.some((i) => i.label === 'Add to Dictionary')).toBe(true)
})

test('a correct word in a field gets only the edit items, greyed where they do nothing', () => {
  const menu = editMenu({ isEditable: true, misspelledWord: '', dictionarySuggestions: [], editFlags: { ...flags, canCut: false, canCopy: false } }, spell().actions)!
  expect(menu.map((i) => i.role ?? i.type)).toEqual(['cut', 'copy', 'paste', 'separator', 'selectAll'])
  expect(menu.slice(0, 2).every((i) => i.enabled === false)).toBe(true)
})

test('outside a text field there is no menu', () => {
  expect(editMenu({ isEditable: false, misspelledWord: '', dictionarySuggestions: [], editFlags: flags }, spell().actions)).toBeUndefined()
})
