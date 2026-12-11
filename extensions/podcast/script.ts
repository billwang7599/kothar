// The episode's script: two hosts talking through a source, written in one model call on the user's own engine.

export type Host = 'A' | 'B'
export type Line = { host: Host; text: string }
export type Script = { title: string; lines: Line[] }

// The hosts' names as the transcript shows them. A is the one who leads; B asks and pushes back.
export const HOSTS: Record<Host, string> = { A: 'Maya', B: 'Theo' }

export const SCRIPT_PROMPT = `You write the script of a short podcast episode: two hosts talking through a source the user gives you, so they can listen to it instead of reading it.

The hosts:
- ${HOSTS.A} leads. She has read the source closely and explains it.
- ${HOSTS.B} is curious and sharp. He asks what a listener would ask, pushes back, and sums up.

How it should sound:
- A real conversation, warm and natural, not a lecture read in turns. Short turns, mostly one to three sentences.
- Open with a one-line hook about what the episode covers, then the most important findings first, then the nuance.
- Stay faithful to the source: no facts, numbers or names it doesn't contain. Say when the source is unsure.
- Written for the ear: no Markdown, bullet points, URLs, citations, tables or emoji. Spell out symbols and say numbers the way a person would.
- About 900 to 1400 words in all (6 to 9 minutes). End with a short wrap-up of the takeaways.

Reply with JSON only, of this shape: {"title": "a short episode title", "lines": [{"host": "A", "text": "..."}, {"host": "B", "text": "..."}]}`

export const SCRIPT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    lines: {
      type: 'array',
      items: { type: 'object', properties: { host: { type: 'string', enum: ['A', 'B'] }, text: { type: 'string' } }, required: ['host', 'text'] },
    },
  },
  required: ['title', 'lines'],
}

// Long sources are cut, so the call stays well inside every engine's context and quick enough to wait for.
export const MAX_SOURCE_CHARS = 60_000

export function scriptRequest(title: string, text: string): string {
  const source = text.length > MAX_SOURCE_CHARS ? `${text.slice(0, MAX_SOURCE_CHARS)}\n\n[The rest of the source was cut for length.]` : text
  return `<source title="${title.replace(/"/g, "'")}">\n${source}\n</source>\n\nWrite the episode about this source.`
}

/** The script a model replied with, read leniently (a code fence round it, prose before it), or an error saying why not. */
export function parseScript(reply: string, fallbackTitle: string): Script {
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('The model didn’t write a script')
  let data: unknown
  try {
    data = JSON.parse(reply.slice(start, end + 1))
  } catch {
    throw new Error('The model’s script wasn’t valid JSON')
  }
  const raw = (data as { lines?: unknown })?.lines
  const lines: Line[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const text = typeof item?.text === 'string' ? spoken(item.text) : ''
      if (!text) continue
      const host: Host = item.host === 'B' || item.host === HOSTS.B ? 'B' : 'A'
      lines.push({ host, text })
    }
  }
  if (lines.length < 2) throw new Error('The model’s script had no conversation in it')
  const title = typeof (data as { title?: unknown }).title === 'string' && (data as { title: string }).title.trim() ? (data as { title: string }).title.trim() : fallbackTitle
  return { title: title.slice(0, 120), lines }
}

// What a voice reads: Markdown marks and links taken out, spaces closed up.
export function spoken(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A line cut into pieces a voice model reads well (under about max characters), at sentence ends where it can. */
export function pieces(text: string, max = 360): string[] {
  if (text.length <= max) return [text]
  const sentences = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [text]
  const out: string[] = []
  let current = ''
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > max) {
      out.push(current.trim())
      current = ''
    }
    if (sentence.length > max) {
      for (let at = 0; at < sentence.length; at += max) out.push(sentence.slice(at, at + max).trim())
    } else current += sentence
  }
  if (current.trim()) out.push(current.trim())
  return out.filter(Boolean)
}

export const transcript = (script: Script) => script.lines.map((l) => `**${HOSTS[l.host]}:** ${l.text}`).join('\n\n')
