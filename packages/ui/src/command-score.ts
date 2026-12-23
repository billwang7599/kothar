// How well a command or action matches what's typed: shared by the command palette (command-palette.tsx, loaded late)
// and the Actions list (launch code).
import type { PaletteCommand } from './command-palette.tsx'

const fold = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ’']/g, '')

/**
 * Whether the letters of `query` come in order in `text`, starting at the start of a word and with no more letters
 * skipped than typed ("lft sdbr" in "left sidebar", not "git" in "engines settings"). Higher is tighter; null is no match.
 */
function subsequence(query: string, text: string): number | null {
  if (query.length < 2) return null
  for (let start = text.indexOf(query[0]!); start >= 0; start = text.indexOf(query[0]!, start + 1)) {
    if (start > 0 && /[a-z0-9]/.test(text[start - 1]!)) continue
    let at = start
    let gaps = 0
    for (const letter of query.slice(1)) {
      const next = text.indexOf(letter, at + 1)
      if (next < 0) return null
      gaps += next - at - 1
      at = next
    }
    if (gaps <= query.length) return -gaps
  }
  return null
}

/**
 * How well a command matches what's typed, or null for not at all. Best: the label starts with it; then a word of the
 * label does; then the label holds it; then every typed word is somewhere in its label, group or other names; last, its
 * letters come in order in the label ("tgsb" for Toggle sidebar).
 */
export function commandScore(command: Pick<PaletteCommand, 'label' | 'group' | 'words'>, query: string): number | null {
  const q = fold(query.trim())
  if (!q) return 0
  const label = fold(command.label)
  if (label.startsWith(q)) return 1000
  if (label.split(/[\s/›·-]+/).some((word) => word.startsWith(q))) return 800
  if (label.includes(q)) return 600
  const words = q.split(/\s+/)
  const all = `${label} ${fold(command.group)} ${fold(command.words ?? '')}`
  if (words.every((w) => all.includes(w))) return 400 + words.filter((w) => label.includes(w)).length
  const letters = subsequence(q.replace(/\s+/g, ''), label)
  return letters === null ? null : 200 + Math.max(-150, letters)
}
