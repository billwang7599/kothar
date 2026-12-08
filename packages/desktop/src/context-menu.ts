import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'

// Electron shows no menu of its own on a right-click. In a text field (a note, the message box, a setting) Kothar
// shows the one a Mac app does: spelling suggestions for a misspelled word, then Cut, Copy, Paste and Select All.
// Elsewhere it shows nothing, and a page's own right-click menu (a row's Rename) never gets here: it handles the
// event itself.

type Params = Pick<ContextMenuParams, 'isEditable' | 'misspelledWord' | 'dictionarySuggestions' | 'editFlags'>

export interface SpellActions {
  replace(word: string): void
  learn(word: string): void
}

/** The menu for a right-click, or none outside a text field. */
export function editMenu(params: Params, spell: SpellActions): MenuItemConstructorOptions[] | undefined {
  if (!params.isEditable) return undefined
  const items: MenuItemConstructorOptions[] = []
  const word = params.misspelledWord
  if (word) {
    const suggestions = params.dictionarySuggestions.slice(0, 5)
    if (suggestions.length) for (const s of suggestions) items.push({ label: s, click: () => spell.replace(s) })
    else items.push({ label: 'No Guesses Found', enabled: false })
    items.push({ type: 'separator' }, { label: 'Add to Dictionary', click: () => spell.learn(word) }, { type: 'separator' })
  }
  const can = params.editFlags
  items.push(
    { role: 'cut', enabled: can.canCut },
    { role: 'copy', enabled: can.canCopy },
    { role: 'paste', enabled: can.canPaste },
    { type: 'separator' },
    { role: 'selectAll', enabled: can.canSelectAll },
  )
  return items
}
