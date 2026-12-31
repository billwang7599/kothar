// What's typed while the startup intro still covers the workspace. The message box can't take keys yet (nothing under
// the intro has focus, and it isn't laid out: intro-news.ts), so they're kept here, and go into the open chat's box, unsent,
// as it takes the cursor (composer-focus.ts). A letter the intro used itself, to go on or to jump to its end, counts only
// with more typing after it: it was the start of the words then, and just a way to skip the intro otherwise.
import { isMac } from './shortcuts.ts'

/** How long the words wait for a message box once the intro has gone: as long as the ask for its cursor does. */
export const EARLY_KEYS_WAIT_MS = 1500
/** How soon after the intro's last key the first one in the message box still goes on with the same words. */
export const SAME_WORDS_MS = 1000

let keys: KeyboardEvent[] = []
let used = new WeakSet<Event>()
let stop: (() => void) | undefined
let lapse: ReturnType<typeof setTimeout> | undefined

/** The intro went on, or jumped to its end, for this key: on its own it isn't typing. */
export const introUsed = (event: Event) => void used.add(event)

/** Forgets what was typed and stops listening: the intro led to setup, or no message box came. */
export function forgetEarlyKeys() {
  stop?.()
  stop = undefined
  clearTimeout(lapse)
  lapse = undefined
  keys = []
  used = new WeakSet()
}

/** Keeps what's typed from now on, until a message box takes it or it's forgotten. */
export function keepEarlyKeys() {
  forgetEarlyKeys()
  const keep = (event: KeyboardEvent) => void keys.push(event)
  window.addEventListener('keydown', keep)
  stop = () => window.removeEventListener('keydown', keep)
}

/** The intro has gone: a message box takes the words soon, or none does. */
export function earlyKeysLapse() {
  if (stop) lapse ??= setTimeout(forgetEarlyKeys, EARLY_KEYS_WAIT_MS)
}

const isShortcut = (e: KeyboardEvent) => e.metaKey || ((e.ctrlKey || (e.altKey && !isMac())) && !e.getModifierState('AltGraph'))
/** Whether a key press types a character, rather than running a shortcut or moving about. */
const types = (e: KeyboardEvent) => !isShortcut(e) && !e.isComposing && [...e.key].length === 1

/**
 * What the keys would have typed, and whether any of it was typing: a letter the intro didn't use. Enter never sends:
 * between words it's a new line. Space, Enter and the like add nothing when the intro used them.
 */
function typed() {
  let text = ''
  let typing = false
  for (const e of keys) {
    // Asked now, not as it was pressed: whoever used the key may have heard it after us.
    if (e.defaultPrevented || e.isComposing || e.repeat || isShortcut(e)) continue
    const letter = types(e) && e.key !== ' '
    if (used.has(e)) {
      if (letter) text += e.key
    } else if (types(e)) {
      text += e.key
      typing ||= letter
    } else if (e.key === 'Backspace') text = [...text].slice(0, -1).join('')
    else if (e.key === 'Enter') text += '\n'
  }
  return { text: text.trimStart().replace(/\n+$/, ''), typing }
}

/** Whether words are waiting for a message box to take them, not only a key that skipped the intro. */
export const typedEarly = () => lapse !== undefined && typed().typing

/** Adds text after what the message box holds, as typing it there would. */
function add(box: HTMLTextAreaElement, text: string) {
  const draft = box.value
  const value = draft + (draft && !/\s$/.test(draft) ? ' ' : '') + text
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value)
  box.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * Someone typing slowly is one letter in when the intro has gone: if the next key in the box comes soon enough to be the
 * same words, `text` goes in ahead of it. Any other key, or a later one, lets it go.
 */
function addWithNextKey(box: HTMLTextAreaElement, text: string, last: number) {
  const next = (e: KeyboardEvent) => {
    if (e.key === 'Shift' || e.key === 'CapsLock') return
    box.removeEventListener('keydown', next)
    if (types(e) && e.timeStamp - last < SAME_WORDS_MS) add(box, text)
  }
  box.addEventListener('keydown', next)
}

/**
 * Adds what was typed early after what the message box holds, as typing there would, and stops keeping keys. Only once
 * the intro has gone: the box asks for the cursor under it too (main.tsx, the first list of chats), with more to come.
 */
export function giveEarlyKeys(box: HTMLTextAreaElement) {
  if (lapse === undefined) return
  const { text, typing } = typed()
  const last = keys.at(-1)?.timeStamp ?? 0
  forgetEarlyKeys()
  if (!text) return
  if (typing) add(box, text)
  else addWithNextKey(box, text, last)
}
