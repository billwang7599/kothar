// A research run's short title, from its question alone (no model call): the question's first sentence, with the
// asking ("Can you research…", "Please…") taken off, cut to a few whole words. Never cut mid-word: a single word longer
// than the limit is kept whole. Its full question shows under it as quieter text.

export const TITLE_CHARS = 48

// Asking that says nothing about the subject, taken off the front (repeatedly, so "Please can you research" goes too).
const ASKING = [
  /^(?:please|pls|hey|hi|ok(?:ay)?|so)\b[,:]?\s*/i,
  /^(?:can|could|would|will) you(?: please)?\s*/i,
  /^(?:i(?:'|’)?d like (?:you )?to|i want (?:you )?to|i need (?:you )?to|help me)\s*/i,
  /^(?:do (?:a |some )?)?(?:deep |in-depth |thorough )?(?:research|investigate|look into|dig into|find out|tell me|explain|figure out)(?: (?:on|about|into|whether|if))?\b[,:]?\s*/i,
  /^(?:a )?(?:deep |in-depth |thorough )?research (?:on|about|into)\s*/i,
]

// Words a title shouldn't end on.
const TRAILING = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'on', 'in', 'into', 'for', 'to', 'with', 'by', 'at', 'from', 'vs', 'vs.',
  'versus', 'about', 'as', 'is', 'are', 'was', 'were', 'be', 'that', 'which', 'who', 'than', 'their', 'its', 'my', 'our',
  'your', 'between', 'over', 'under', 'per', 'via', 'when', 'where', 'how', 'what', 'why', 'if', 'whether',
])

export function titleOf(question: string, max = TITLE_CHARS): string {
  const line = question.replace(/\s+/g, ' ').trim()
  if (!line) return 'Research'
  // The first sentence: up to a ? or !, or a . before a capital letter or the end (so "e.g. this" and "3.5" stay).
  const sentence = line.match(/^.*?(?:[?!]|\.(?=\s+\p{Lu}|$))/u)?.[0] ?? line
  let text = sentence
  for (let again = true; again; ) {
    again = false
    for (const re of ASKING) {
      const next = text.replace(re, '')
      if (next !== text && next.trim()) {
        text = next
        again = true
      }
    }
  }
  text = text.replace(/[?!.,;:]+$/, '').trim()
  if (!text) text = sentence.replace(/[?!.,;:]+$/, '').trim() || line
  // A long sentence stops at its first clause (a comma, colon, bracket or dash) when that clause says enough alone.
  const clause = text.match(/^(.*?)\s*(?:[,;:(]|\s[—–-]\s)/)?.[1]?.trim()
  if (clause && text.length > max && clause.split(' ').length >= 3) text = clause
  const words = text.split(' ')
  let kept: string[] = []
  for (const word of words) {
    const next = [...kept, word].join(' ')
    if (kept.length && next.length > max) break
    kept.push(word)
  }
  const cut = kept.length < words.length
  if (cut) {
    while (kept.length > 1 && TRAILING.has(kept[kept.length - 1]!.toLowerCase().replace(/[,;:]+$/, ''))) kept = kept.slice(0, -1)
  }
  const title = kept.join(' ').replace(/[,;:—–-]+$/, '').trim()
  // A question kept whole keeps its question mark; a cut one reads as a title.
  const whole = !cut && sentence === line && /\?$/.test(line) && text === sentence.replace(/[?!.,;:]+$/, '').trim()
  const out = title.charAt(0).toUpperCase() + title.slice(1)
  return whole ? `${out}?` : out
}
