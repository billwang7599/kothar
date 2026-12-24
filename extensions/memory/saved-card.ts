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

type Card = { key: string; saves: unknown }

// The whole JSON objects in text from `from`, in order, until one is cut off: braces and brackets matched, strings
// skipped. For what's left of a card cut short.
const wholeObjects = (text: string, from: number): unknown[] => {
  const found: unknown[] = []
  let depth = 0
  let start = -1
  let quoted = false
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '{' || c === '[') {
      if (depth++ === 0) start = i
    } else if (c === '}' || c === ']') {
      if (--depth < 0) break
      if (depth === 0) {
        try {
          found.push(JSON.parse(text.slice(start, i + 1)))
        } catch {
          break
        }
      }
    }
  }
  return found
}

// What a damaged line still holds. A save cut short (a crash, a full disk) left the start of a card; an append after it
// then glued the next card on, whole. Each card in the line counts, and one cut off keeps its key and the saves it got
// to; a card whose key was cut off is gone.
const cardsIn = (line: string): Card[] =>
  line.split(/(?=\{"key":)/).flatMap((part): Card[] => {
    try {
      const card = JSON.parse(part) as { key?: unknown; saves?: unknown }
      return typeof card.key === 'string' ? [{ key: card.key, saves: card.saves }] : []
    } catch {
      const key = /^\{"key":("(?:[^"\\]|\\.)*")/.exec(part)
      if (!key) return []
      const saves = part.indexOf('"saves":[', key[0].length)
      return [{ key: JSON.parse(key[1]!) as string, saves: saves < 0 ? [] : wholeObjects(part, saves + '"saves":['.length) }]
    }
  })

const cardsOf = (storage: ExtensionStorage) =>
  (storage.read(SAVED_FILE) ?? '').split('\n').flatMap((line): Card[] => {
    if (!line) return []
    try {
      const card = JSON.parse(line) as { key?: unknown; saves?: unknown }
      return typeof card.key === 'string' ? [{ key: card.key, saves: card.saves }] : []
    } catch {
      return cardsIn(line)
    }
  })

// Keeps a turn's saves under a new key, unique in the chat, and returns it. at: when the turn ended (host.now()).
// The whole file is written again (storage.write, to a file beside it, then renamed over it), never appended to, so a
// crash leaves the cards as they were or with this one, never half of it. A line already cut short is kept as it is,
// on a line of its own, so what's left of it still reads.
export function storeSaves(storage: ExtensionStorage, at: string, saves: Save[]): string {
  const text = storage.read(SAVED_FILE) ?? ''
  const taken = new Set(cardsOf(storage).map((card) => card.key))
  let key = at
  for (let n = 2; taken.has(key); n++) key = `${at}-${n}`
  storage.write(SAVED_FILE, `${text && !text.endsWith('\n') ? `${text}\n` : text}${JSON.stringify({ key, saves })}\n`)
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

// A card whose saves were lost from saved-cards.jsonl (cut short with its key): a quiet line instead of nothing, since
// what it saved is still in Learned. Nothing for the user to do, so it isn't an error.
export const LOST_CARD = 'This card couldn’t be restored. What was saved is still in Memory.'

export function savedCard(saves: Save[], lines: LearnedLine[]): ExtensionView {
  if (!saves.length) return { type: 'text', text: LOST_CARD, tone: 'muted', small: true }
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
      // A damaged line is left as it is: what's left of it still reads (cardsIn).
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
