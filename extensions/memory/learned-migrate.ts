// Learned's files from before, moved into learned-items.md and learned-items.json once, losing nothing.
import type { ExtensionStorage } from '@kothar/extension-api'
import {
  agentLines,
  byFirstSource,
  changeState,
  cleanLine,
  DISMISSED_MAX,
  isUserPin,
  LEARNED_STATE_FILE,
  LINE_MAX_CHARS,
  linesText,
  normalized,
  parseLines,
  readLines,
  stateNow,
  writeLines,
  type LearnedState,
} from './learned.ts'
import { setAside } from './saved-json.ts'

// Where Learned was before: shared with the user's pins in pinned.md / pinned.json (later the Pinned extension's,
// whose pins Bookmarks moved in), and
// before that learned.md / learned.json. Read once and moved into learned-items.md / .json (migrateLearned).
export const SHARED_PINNED_FILE = 'pinned.md'
export const SHARED_PINNED_STATE_FILE = 'pinned.json'
export const LEGACY_LEARNED_FILE = 'learned.md'
export const LEGACY_LEARNED_STATE_FILE = 'learned.json'

const readJson = (text: string | undefined): LearnedState => {
  try {
    const parsed = JSON.parse(text ?? '{}') as LearnedState
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Moves a chat's Learned into learned-items.md and learned-items.json, once, losing nothing: the agent's lines in the
 * pinned.md it shared with the user's pins, and the cursor, deleted lines and switch in pinned.json; and from before
 * that, learned.md and learned.json. The new files are written first; then pinned.md keeps only the user's pins and
 * pinned.json only the switch (left for Bookmarks to read the pins from), and learned.md and learned.json go. Returns whether
 * anything moved.
 */
export function migrateLearned(storage: ExtensionStorage): boolean {
  const shared = parseLines(storage.read(SHARED_PINNED_FILE))
  const sharedLines = agentLines(shared)
  const sharedStateText = storage.read(SHARED_PINNED_STATE_FILE)
  const sharedState = readJson(sharedStateText)
  const sharedHasState = sharedState.cursor !== undefined || sharedState.dismissed !== undefined
  const legacy = storage.read(LEGACY_LEARNED_FILE)
  const legacyStateText = storage.read(LEGACY_LEARNED_STATE_FILE)
  // A chat switched off before any pass ran has only the switch: Learned takes it too, once.
  const sharedSwitch = typeof sharedState.on === 'boolean' && storage.read(LEARNED_STATE_FILE) === undefined
  if (!sharedLines.length && !sharedHasState && !sharedSwitch && legacy === undefined && legacyStateText === undefined) return false
  // Read first: while it can't be read, nothing moves yet.
  const now = stateNow(storage)
  let lines = readLines(storage)
  for (const line of [...sharedLines, ...agentLines(parseLines(legacy))]) {
    if (!lines.some((l) => normalized(l.text) === normalized(line.text))) lines = [...lines, line]
  }
  writeLines(storage, [...lines].sort(byFirstSource))
  const legacyState = readJson(legacyStateText)
  const dismissed = [...new Set([...(legacyState.dismissed ?? []), ...(sharedState.dismissed ?? []), ...(now.dismissed ?? [])])].slice(-DISMISSED_MAX)
  const cursor = now.cursor ?? sharedState.cursor ?? legacyState.cursor
  const on = now.on ?? sharedState.on
  changeState(storage, () => ({
    ...(cursor !== undefined && { cursor }),
    ...(dismissed.length && { dismissed }),
    ...(typeof on === 'boolean' && { on }),
  }))
  // Only now, with learned-items written: what's left of the shared files is the user's pins, for Bookmarks.
  if (sharedLines.length) {
    const pins = shared.filter(isUserPin)
    if (pins.length) storage.write(SHARED_PINNED_FILE, linesText(pins))
    else storage.remove(SHARED_PINNED_FILE)
  }
  if (sharedHasState) {
    if (typeof sharedState.on === 'boolean') storage.write(SHARED_PINNED_STATE_FILE, JSON.stringify({ on: sharedState.on }, null, 2) + '\n')
    else storage.remove(SHARED_PINNED_STATE_FILE)
  }
  storage.remove(LEGACY_LEARNED_FILE)
  setAside(storage, LEGACY_LEARNED_STATE_FILE)
  storage.remove(LEGACY_LEARNED_STATE_FILE)
  return true
}

// A space's own instructions from before spaces lost them: the chat folder's AGENTS.md, which the Context tab edited.
// Read once into Learned and kept beside it under SPACE_INSTRUCTIONS_KEPT, so nothing written is lost.
export const SPACE_INSTRUCTIONS_FILE = 'AGENTS.md'
export const SPACE_INSTRUCTIONS_KEPT = 'AGENTS.migrated.md'

/** A long line as Learned lines, split between sentences (or words) so none is cut short. */
const sentencesOf = (text: string): string[] => {
  const out: string[] = []
  let line = ''
  for (const piece of text.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [text]) {
    for (const word of piece.length > LINE_MAX_CHARS ? piece.split(/(?<=\s)/) : [piece]) {
      if (line && (line + word).trim().length > LINE_MAX_CHARS) {
        out.push(line.trim())
        line = ''
      }
      line += word
    }
  }
  if (line.trim()) out.push(line.trim())
  return out
}

/**
 * Moves a space's (or a subagent's) old AGENTS.md into its Learned, once: each line that says something (not a heading,
 * a comment or a secret) becomes a Learned line, after the ones already there and without repeating one; then the
 * file is kept as AGENTS.migrated.md (never deleted) and AGENTS.md goes, so it isn't read twice. An empty file is left
 * alone. Running it again does nothing. Returns whether anything moved.
 */
export function migrateSpaceInstructions(storage: ExtensionStorage): boolean {
  const text = storage.read(SPACE_INSTRUCTIONS_FILE)
  if (text === undefined || !text.trim()) return false
  let lines = readLines(storage)
  const body = text.replace(/<!--[\s\S]*?-->/g, '')
  for (const raw of body.split('\n')) {
    const trimmed = raw.trim()
    if (!trimmed || /^#{1,6}\s/.test(trimmed) || /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) continue
    for (const part of sentencesOf(trimmed.replace(/^([-*+]|\d+[.)])\s+/, ''))) {
      const line = cleanLine(part, [], 0)
      if (line && !lines.some((l) => normalized(l.text) === normalized(line.text))) lines = [...lines, line]
    }
  }
  writeLines(storage, lines)
  let kept = SPACE_INSTRUCTIONS_KEPT
  for (let n = 2; storage.read(kept) !== undefined && storage.read(kept) !== text; n++) kept = `AGENTS.migrated-${n}.md`
  storage.write(kept, text)
  storage.remove(SPACE_INSTRUCTIONS_FILE)
  return true
}
