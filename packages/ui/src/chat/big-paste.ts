// A very large paste (a log, a file's contents) goes with the message as a text file instead of filling the box: a box
// holding tens of thousands of characters lags on every keystroke, and the text reads better to the agent as a file.

/** A paste longer than this many characters becomes a file. */
export const BIG_PASTE_CHARS = 16_000
/** A paste of more lines than this becomes a file, however short its lines. */
export const BIG_PASTE_LINES = 300

/** Whether pasted text is big enough to attach as a file rather than put in the box. */
export function isBigPaste(text: string) {
  if (text.length > BIG_PASTE_CHARS) return true
  let lines = 1
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) if (++lines > BIG_PASTE_LINES) return true
  return false
}

/** The pasted file's name: "Pasted text.txt", or "Pasted text 2.txt" and on when the box already has one. */
export function pasteName(taken: readonly string[]) {
  const names = new Set(taken)
  for (let n = 1; ; n++) {
    const name = n === 1 ? 'Pasted text.txt' : `Pasted text ${n}.txt`
    if (!names.has(name)) return name
  }
}
