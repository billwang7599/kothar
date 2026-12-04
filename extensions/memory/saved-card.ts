// What the agent saved to Learned in a turn (learn, learn with replaces, forget_learned), as one card under its reply:
// "Remembered: …", "Updated memory: …" (the old wording on hover), "Forgot: …". The card is a note view (host.note with
// view), and its key holds the saves, so the card draws again from the chat's log after a reload. Each row says
// whether it still stands, read from Learned as it is now: Undo shows only while it does.
import type { ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import { normalized, type LearnedLine } from './learned.ts'

export const SAVED_VIEW = 'remembered'

// add: text was noted. replace: text took old's place. forget: old was forgotten.
export type Save = { kind: 'add'; line: LearnedLine } | { kind: 'replace'; line: LearnedLine; old: LearnedLine } | { kind: 'forget'; old: LearnedLine }

const VERB = { add: 'Remembered', replace: 'Updated memory', forget: 'Forgot' } as const

export const keyOf = (saves: Save[]) => JSON.stringify(saves)

const isLine = (value: unknown): value is LearnedLine =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as LearnedLine).text === 'string' &&
  Array.isArray((value as LearnedLine).from) &&
  (value as LearnedLine).from.every((id) => typeof id === 'number')

// The saves a card's key holds; a key from elsewhere, or a broken one, holds none.
export function savesOf(key: string): Save[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(key)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap((save: Record<string, unknown>): Save[] => {
    if (save?.kind === 'add' && isLine(save.line)) return [{ kind: 'add', line: save.line }]
    if (save?.kind === 'replace' && isLine(save.line) && isLine(save.old)) return [{ kind: 'replace', line: save.line, old: save.old }]
    if (save?.kind === 'forget' && isLine(save.old)) return [{ kind: 'forget', old: save.old }]
    return []
  })
}

// The card's text where it can't be drawn (Memory off, or left out of the chat): one line per save.
export const savesText = (saves: Save[]) => saves.map((save) => `${VERB[save.kind]}: ${save.kind === 'forget' ? save.old.text : save.line.text}`).join('\n')

const indexIn = (lines: LearnedLine[], text: string) => lines.findIndex((line) => normalized(line.text) === normalized(text))

// Whether the save still stands in Learned now, so Undo can take it back.
export function stands(save: Save, lines: LearnedLine[]): boolean {
  if (save.kind === 'forget') return indexIn(lines, save.old.text) < 0
  if (save.kind === 'replace') return indexIn(lines, save.line.text) >= 0 && indexIn(lines, save.old.text) < 0
  return indexIn(lines, save.line.text) >= 0
}

// Learned with the save taken back, or undefined when it no longer stands. undone: the wording the agent saved, which
// goes on the forgotten list so the background pass doesn't note it again (none for a forget put back).
export function undo(save: Save, lines: LearnedLine[]): { lines: LearnedLine[]; undone?: string } | undefined {
  if (!stands(save, lines)) return undefined
  if (save.kind === 'forget') return { lines: [...lines, save.old] }
  const at = indexIn(lines, save.line.text)
  if (save.kind === 'replace') return { lines: lines.map((line, i) => (i === at ? save.old : line)), undone: save.line.text }
  return { lines: lines.filter((_, i) => i !== at), undone: save.line.text }
}

// Where a row opens Learned: the line it saved, if Learned still has it.
export const lineOf = (save: Save, lines: LearnedLine[]) => {
  const index = indexIn(lines, save.kind === 'forget' ? save.old.text : save.line.text)
  return index < 0 ? undefined : index
}

const UNDO_HINT = {
  add: 'Forget it again',
  replace: 'Put the old wording back',
  forget: 'Remember it again',
} as const
// What a row says once the save no longer stands (Undo, or a later change).
const SINCE = { add: 'No longer kept', replace: 'Changed since', forget: 'Kept again' } as const

export function savedCard(saves: Save[], lines: LearnedLine[]): ExtensionView {
  const items = saves.map((save, i): ExtensionListItem => {
    const text = save.kind === 'forget' ? save.old.text : save.line.text
    const live = stands(save, lines)
    const was = save.kind === 'replace' ? `Before: ${save.old.text}\n` : ''
    return {
      key: `s${i}`,
      label: `${VERB[save.kind]}: ${text}`,
      wrap: true,
      ...(!live && { detail: SINCE[save.kind] }),
      action: { name: 'open', value: i },
      hint: `${was}Open it in Memory`,
      ...(live && { button: { label: 'Undo', action: { name: 'undo', value: i }, hint: UNDO_HINT[save.kind] } }),
    }
  })
  return { type: 'list', label: 'Saved to memory', items }
}
