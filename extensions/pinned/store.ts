// Pinned's list: the messages the user pinned, in the chat's pinned.md, one "- text (you pinned N)" line each, N being
// the message's memory id (what zoom opens). Plain Markdown, so agents read it with ordinary file tools. The chat's own
// on/off switch is in pinned.json.
//
// Until Memory Tree moves them out (once per chat, into its learned-items.md), pinned.md may still hold the agent's
// Learned lines from before Pinned was its own extension ("- text (from N)"): Pinned leaves those as they are.
import type { ChatEntry, ExtensionStorage } from '@kothar/extension-api'

export const PINNED_FILE = 'pinned.md'
export const PINNED_STATE_FILE = 'pinned.json'
// The Pins extension's file, from before Pinned: its pinned messages by log entry, moved into pinned.md once.
export const LEGACY_PINS_FILE = 'pins.json'
// A pinned message is kept to this much (on one line); the whole message is a click (or a zoom) away.
export const MESSAGE_PIN_MAX_CHARS = 500
// What a session gets of the list at most. Past it, the oldest pinned messages are cut shorter, then left as a pointer
// to their message.
export const PINNED_BLOCK_MAX_CHARS = 6_000
export const SHORT_PIN_CHARS = 120

// by: 'user' for a pinned message; a line without it is one of Memory's that hasn't moved out yet.
export type PinLine = { text: string; from: number[]; by?: 'user' }
export type PinState = { on?: boolean }

// Text that looks like a credential (the same patterns as Memory Tree's): taken out of a pinned message.
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{6,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{10,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g,
  /\b(?:password|passwd|pwd|secret|token|api[_ -]?key|access[_ -]?key)\s*(?:is\s*)?[:=]\s*\S{4,}/gi,
  // A long run of mixed letters and digits, as random keys are.
  /\b(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}\b/g,
]
const redact = (text: string) => SECRET_PATTERNS.reduce((out, pattern) => out.replace(pattern, '[secret]'), text)
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
export const normalized = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// A line's source: "(you pinned 12)", a pinned message, or "(from 12, 40)", one of Memory's lines.
const SOURCE = /\s*\((from|you pinned) ((?:\d+)(?:,\s*\d+)*)\)$/
const SOURCE_TAIL = /\s*\((?:from|you pinned) [\d,\s]+\)$/

/** The lines of a pinned.md. Anything that isn't a "- " line is skipped. */
export function parseLines(text: string | undefined): PinLine[] {
  const lines: PinLine[] = []
  for (const raw of (text ?? '').split('\n')) {
    const match = raw.match(/^\s*[-*]\s+(.*?)\s*$/)
    if (!match?.[1]) continue
    const from = match[1].match(SOURCE)
    const body = from ? match[1].slice(0, from.index) : match[1]
    if (!body.trim()) continue
    const ids = from ? from[2]!.split(/,\s*/).map(Number) : []
    lines.push({ text: body.trim(), from: ids, ...(from?.[1] === 'you pinned' && { by: 'user' as const }) })
  }
  return lines
}

export const lineText = ({ text, from, by }: PinLine) => `- ${text}${from.length ? ` (${by === 'user' ? 'you pinned' : 'from'} ${from.join(', ')})` : ''}`
export const linesText = (lines: PinLine[]) => (lines.length ? lines.map(lineText).join('\n') + '\n' : '')
export const isPin = (line: PinLine) => line.by === 'user' && line.from[0] !== undefined
const byFirstSource = (a: PinLine, b: PinLine) => (a.from[0] ?? Infinity) - (b.from[0] ?? Infinity)

/** The chat's pinned messages, in the order of their messages. */
export const readPins = (storage: ExtensionStorage) => parseLines(storage.read(PINNED_FILE)).filter(isPin)

/** Writes the chat's pinned messages, keeping any line of Memory's still in the file as it is. */
export function writePins(storage: ExtensionStorage, pins: PinLine[]) {
  const others = parseLines(storage.read(PINNED_FILE)).filter((line) => !isPin(line))
  const lines = [...others, ...pins].sort(byFirstSource)
  if (lines.length) storage.write(PINNED_FILE, linesText(lines))
  else storage.remove(PINNED_FILE)
}

export const readState = (storage: ExtensionStorage): PinState => {
  try {
    const parsed = JSON.parse(storage.read(PINNED_STATE_FILE) ?? '{}') as PinState
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}
export const writeState = (storage: ExtensionStorage, state: PinState) => storage.write(PINNED_STATE_FILE, JSON.stringify(state, null, 2) + '\n')

/** A message as Pinned keeps it: on one line, any secret taken out, cut at MESSAGE_PIN_MAX_CHARS. Undefined for an empty one. */
export function messagePin(text: string, id: number): PinLine | undefined {
  const clean = clip(redact(oneLine(text)).replace(SOURCE_TAIL, ''), MESSAGE_PIN_MAX_CHARS)
  return clean ? { text: clean, from: [id], by: 'user' } : undefined
}

/** Pins message id, or unpins it if it was pinned. */
export function togglePin(pins: PinLine[], id: number, text: string): PinLine[] {
  const at = pins.findIndex((line) => line.from[0] === id)
  if (at >= 0) return pins.filter((_, i) => i !== at)
  const pin = messagePin(text, id)
  return pin ? [...pins, pin].sort(byFirstSource) : pins
}

/** The pin a user or agent names: "#12" or 12, the message's number, else its words (the closest match). */
export function findPin(pins: PinLine[], which: unknown): number {
  const number = typeof which === 'number' ? which : typeof which === 'string' ? which.match(/^\s*#?(\d+)\s*$/)?.[1] : undefined
  if (number !== undefined) return pins.findIndex((line) => line.from[0] === Number(number))
  if (typeof which !== 'string' || !normalized(which)) return -1
  const wanted = normalized(which.replace(/^[-*]\s+/, '').replace(SOURCE_TAIL, ''))
  const exact = pins.findIndex((line) => normalized(line.text) === wanted)
  if (exact >= 0) return exact
  return pins.findIndex((line) => normalized(line.text).includes(wanted) || wanted.includes(normalized(line.text)))
}

/** Where each memory message is in the chat's log (the core's numbering: memory.ts), message id → entry index. */
export function messageEntries(entries: ChatEntry[]): number[] {
  const at: number[] = []
  entries.forEach((entry, index) => {
    const counts =
      entry.type === 'user.message' ||
      entry.type === 'worker.report' ||
      entry.type === 'text.completed' ||
      entry.type === 'tool.started' ||
      entry.type === 'tool.completed' ||
      ((entry.type === 'turn.completed' || entry.type === 'session.ended') && !!(entry as { error?: string }).error)
    if (counts) at.push(index)
  })
  return at
}

/**
 * The pins after messages were deleted: each keeps pointing at its message, whose id may have moved, and a pin of a
 * deleted message goes. nowEntries: where each message is in the log now (messageEntries); removed: the log entries
 * deleted, which were messages.
 */
export function remapPins(pins: PinLine[], nowEntries: number[], removed: number[]): PinLine[] {
  const gone = new Set(removed)
  const before = [...new Set([...nowEntries, ...removed])].sort((a, b) => a - b)
  return pins.flatMap((line) => {
    const entry = before[line.from[0] ?? -1]
    if (entry === undefined || gone.has(entry)) return []
    const id = nowEntries.indexOf(entry)
    return id < 0 ? [] : [{ ...line, from: [id] }]
  })
}

/**
 * The list cut to fit a session (max): while it's over, the oldest pinned message is cut to SHORT_PIN_CHARS, then, all
 * of them short and still over, the oldest becomes a pointer to its message.
 */
export function fitPins(pins: PinLine[], max = PINNED_BLOCK_MAX_CHARS): PinLine[] {
  const out = pins.map((line) => ({ ...line }))
  const size = () => linesText(out).length
  for (const line of out) {
    if (size() <= max) return out
    if (line.text.length > SHORT_PIN_CHARS) line.text = clip(line.text, SHORT_PIN_CHARS)
  }
  for (const line of out) {
    if (size() <= max) return out
    line.text = '(a pinned message: zoom to read it)'
  }
  return out
}

/** Pinned as a session reads it: what's on in the chain, the space's (a worker's lead's) first. */
export function pinnedBlock(parts: { pins: PinLine[]; parent?: boolean }[], max = PINNED_BLOCK_MAX_CHARS): string {
  return parts
    .flatMap(({ pins, parent }) => {
      const kept = fitPins(pins, max)
      if (!kept.length) return []
      const heading = parent
        ? "Pinned in your lead's chat (zoom with parent: true to open a source message):"
        : 'Pinned in this chat: messages the user pinned. (you pinned N) is the message, cut short if long; open it with zoom(N, 1).'
      return [`${heading}\n${kept.map(lineText).join('\n')}`]
    })
    .join('\n\n')
}

// The log entries a pins.json lists ({ pins: [{ entry, pinnedAt }] }, or a bare list). A broken file lists none.
function legacyPinEntries(text: string | undefined): number[] {
  if (!text) return []
  try {
    const parsed: unknown = JSON.parse(text)
    const list = Array.isArray(parsed) ? parsed : (parsed as { pins?: unknown })?.pins
    if (!Array.isArray(list)) return []
    const entries = list.map((pin) => (pin as { entry?: unknown })?.entry).filter((e): e is number => Number.isInteger(e) && (e as number) >= 0)
    return [...new Set(entries)]
  } catch {
    return []
  }
}

/**
 * Moves the Pins extension's pinned messages (pins.json, by log entry) into pinned.md, once, each read again from the
 * chat's log through pinOf. pins.json goes only after pinned.md is written. A pin whose message is gone from the log
 * was already dropped by Pins, and is here too. Returns whether anything moved.
 */
export function migratePins(storage: ExtensionStorage, pinOf: (entry: number) => PinLine | undefined): boolean {
  const old = storage.read(LEGACY_PINS_FILE)
  if (old === undefined) return false
  let pins = readPins(storage)
  for (const entry of legacyPinEntries(old)) {
    const pin = pinOf(entry)
    if (pin && !pins.some((line) => line.from[0] === pin.from[0])) pins = [...pins, pin]
  }
  writePins(storage, pins)
  storage.remove(LEGACY_PINS_FILE)
  return true
}
