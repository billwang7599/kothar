// What the agent saved to Learned in a turn (learn, learn with replaces, forget_learned), as one card under its reply:
// "Remembered: …", "Updated memory: …" (the old wording on hover), "Forgot: …", "Already in your instructions: …" (a rule
// the user's global instructions already say, so Learned didn't keep it). The card is a note view (host.note with
// view) in the chat's log; its key (at most 200 characters) names its saves in the chat's saved-cards.jsonl, so it draws
// again after a reload. Each row says whether it still stands, read from Learned as it is now: Undo shows only while
// it does.
import type { ExtensionListItem, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { normalized, type LearnedLine } from './learned.ts'

export const SAVED_VIEW = 'remembered'

// add: text was noted. replace: text took old's place. forget: old was forgotten. covered: text wasn't kept, as the user's
// instructions already say it.
export type Save =
  | { kind: 'add'; line: LearnedLine }
  | { kind: 'replace'; line: LearnedLine; old: LearnedLine }
  | { kind: 'forget'; old: LearnedLine }
  | { kind: 'covered'; line: LearnedLine }

const VERB = { add: 'Remembered', replace: 'Updated memory', forget: 'Forgot', covered: 'Already in your instructions' } as const

// One card per line: { key, saves }.
export const SAVED_FILE = 'saved-cards.jsonl'

const isLine = (value: unknown): value is LearnedLine =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as LearnedLine).text === 'string' &&
  Array.isArray((value as LearnedLine).from) &&
  (value as LearnedLine).from.every((id) => typeof id === 'number')

const parseSaves = (parsed: unknown): Save[] => {
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap((save: Record<string, unknown>): Save[] => {
    if (save?.kind === 'add' && isLine(save.line)) return [{ kind: 'add', line: save.line }]
    if (save?.kind === 'replace' && isLine(save.line) && isLine(save.old)) return [{ kind: 'replace', line: save.line, old: save.old }]
    if (save?.kind === 'forget' && isLine(save.old)) return [{ kind: 'forget', old: save.old }]
    if (save?.kind === 'covered' && isLine(save.line)) return [{ kind: 'covered', line: save.line }]
    return []
  })
}

const cardsOf = (storage: ExtensionStorage) =>
  (storage.read(SAVED_FILE) ?? '').split('\n').flatMap((line): { key: string; saves: unknown }[] => {
    try {
      const card = JSON.parse(line) as { key?: unknown; saves?: unknown }
      return typeof card.key === 'string' ? [{ key: card.key, saves: card.saves }] : []
    } catch {
      return []
    }
  })

// Keeps a turn's saves under a new key, unique in the chat, and returns it. at: when the turn ended (host.now()).
export function storeSaves(storage: ExtensionStorage, at: string, saves: Save[]): string {
  const taken = new Set(cardsOf(storage).map((card) => card.key))
  let key = at
  for (let n = 2; taken.has(key); n++) key = `${at}-${n}`
  storage.append(SAVED_FILE, JSON.stringify({ key, saves }) + '\n')
  return key
}

// The saves a card's key names; a key it doesn't know, or a broken line, names none.
export const savesOf = (storage: ExtensionStorage, key: string): Save[] => parseSaves(cardsOf(storage).find((card) => card.key === key)?.saves)

// The card's text where it can't be drawn (Memory off, or left out of the chat): one line per save.
export const savesText = (saves: Save[]) => saves.map((save) => `${VERB[save.kind]}: ${save.kind === 'forget' ? save.old.text : save.line.text}`).join('\n')

const indexIn = (lines: LearnedLine[], text: string) => lines.findIndex((line) => normalized(line.text) === normalized(text))

// Whether the save still stands in Learned now, so Undo can take it back.
export function stands(save: Save, lines: LearnedLine[]): boolean {
  if (save.kind === 'forget') return indexIn(lines, save.old.text) < 0
  if (save.kind === 'covered') return indexIn(lines, save.line.text) < 0
  if (save.kind === 'replace') return indexIn(lines, save.line.text) >= 0 && indexIn(lines, save.old.text) < 0
  return indexIn(lines, save.line.text) >= 0
}

// Learned with the save taken back, or undefined when it no longer stands. undone: the wording the agent saved, which
// goes on the forgotten list so the background pass doesn't note it again (none for a forget put back).
export function undo(save: Save, lines: LearnedLine[]): { lines: LearnedLine[]; undone?: string } | undefined {
  if (!stands(save, lines)) return undefined
  if (save.kind === 'forget') return { lines: [...lines, save.old] }
  if (save.kind === 'covered') return { lines: [...lines, save.line] }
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
  covered: 'Keep it in Learned anyway',
} as const
// What a row says once the save no longer stands (Undo, or a later change).
const SINCE = { add: 'No longer kept', replace: 'Changed since', forget: 'Kept again', covered: 'Kept anyway' } as const

export function savedCard(saves: Save[], lines: LearnedLine[]): ExtensionView {
  const items = saves.map((save, i): ExtensionListItem => {
    const text = save.kind === 'forget' ? save.old.text : save.line.text
    const live = stands(save, lines)
    const was = save.kind === 'replace' ? `Before: “${save.old.text}”. ` : ''
    return {
      key: `s${i}`,
      label: `${VERB[save.kind]}: ${text}`,
      wrap: true,
      ...(!live && { detail: SINCE[save.kind] }),
      // A rule Learned didn't keep has nothing to open there.
      ...(save.kind === 'covered' && live ? {} : { action: { name: 'open', value: i }, hint: `${was}Click to open it in Memory.` }),
      ...(live && { button: { label: 'Undo', action: { name: 'undo', value: i }, hint: UNDO_HINT[save.kind] } }),
    }
  })
  return { type: 'list', label: 'Saved to memory', items }
}

/**
 * A turn's saves once the learn check found a rule repeats or changes earlier ones: its "Remembered" becomes "Updated
 * memory" over the first of them (Undo puts that back), and each other one becomes a "Forgot" (Undo keeps it again).
 * Undefined when no save of that rule is an add.
 */
export function mergedSaves(saves: Save[], line: LearnedLine, old: LearnedLine[]): Save[] | undefined {
  const at = saves.findIndex((save) => save.kind === 'add' && normalized(save.line.text) === normalized(line.text))
  if (at < 0 || !old.length) return undefined
  const [first, ...rest] = old
  return [...saves.slice(0, at), { kind: 'replace', line, old: first! }, ...rest.map((o): Save => ({ kind: 'forget', old: o })), ...saves.slice(at + 1)]
}

/**
 * A turn's saves once the learn check found the user's instructions already say a rule, so Learned took it out again:
 * its "Remembered" becomes "Already in your instructions" (Undo keeps it anyway). Its "Updated memory" becomes that
 * too, plus a "Forgot" of the wording it replaced. Undefined when no save of that rule is an add or a replace.
 */
export function coveredSaves(saves: Save[], line: LearnedLine): Save[] | undefined {
  const at = saves.findIndex((save) => (save.kind === 'add' || save.kind === 'replace') && normalized(save.line.text) === normalized(line.text))
  if (at < 0) return undefined
  const save = saves[at]!
  const now: Save[] = [{ kind: 'covered', line }, ...(save.kind === 'replace' ? [{ kind: 'forget' as const, old: save.old }] : [])]
  return [...saves.slice(0, at), ...now, ...saves.slice(at + 1)]
}

/** The same for a card already under a reply: the newest card with that add is rewritten in place. Whether one was. */
export function reviseSaves(storage: ExtensionStorage, line: LearnedLine, old: LearnedLine[]): boolean {
  return reviseCard(storage, (saves) => mergedSaves(saves, line, old))
}

/** coveredSaves for a card already under a reply, rewritten in place. Whether one was. */
export const reviseCovered = (storage: ExtensionStorage, line: LearnedLine): boolean => reviseCard(storage, (saves) => coveredSaves(saves, line))

// The newest card that revise changes is rewritten in place.
function reviseCard(storage: ExtensionStorage, revise: (saves: Save[]) => Save[] | undefined): boolean {
  const raw = (storage.read(SAVED_FILE) ?? '').split('\n')
  for (let i = raw.length - 1; i >= 0; i--) {
    let card: { key?: unknown; saves?: unknown }
    try {
      card = JSON.parse(raw[i]!) as typeof card
    } catch {
      continue
    }
    const next = typeof card.key === 'string' ? revise(parseSaves(card.saves)) : undefined
    if (!next) continue
    raw[i] = JSON.stringify({ key: card.key, saves: next })
    storage.write(SAVED_FILE, raw.join('\n'))
    return true
  }
  return false
}
