// A repo's latest release as the Marketplace uses it, from GitHub's API or the prebuilt file (market-file.ts).
import { createHash } from 'node:crypto'

export const GITHUB_API = 'https://api.github.com'
export const MANIFEST = 'manifest.json'
export const EXTENSION_MAIN = 'main.mjs'

// How much of a release's notes the listing carries: enough for a tooltip; the rest is on GitHub.
const MAX_NOTES_CHARS = 600

// sha256: what the file must be. GitHub gives it for everything uploaded since mid-2025; the prebuilt file always does.
// bytes: the file itself, when the prebuilt file carries it (already checked against sha256).
export type Asset = { name: string; size: number; download: string; api: string; sha256?: string; bytes?: Buffer }
// readAt: when it was looked up, in ms.
export type Release = { tag: string; assets: Asset[]; notes?: string; readAt?: number }

export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// "…" on a line of its own after whole lines, or right after the last whole word.
const MORE = '\n\n…'
// Whole lines, unless that leaves less than this: a first paragraph so long is cut after a word instead.
const MIN_NOTES_CHARS = 200

export function trimNotes(value: unknown): { notes?: string } {
  const body = typeof value === 'string' ? value.trim() : ''
  const notes = body.length > MAX_NOTES_CHARS ? shortened(body.slice(0, MAX_NOTES_CHARS - MORE.length)) : body
  return notes ? { notes } : {}
}

/** The start of notes too long to list, never ending inside a word, a link or code. */
function shortened(start: string) {
  const end = start.lastIndexOf('\n')
  const lines = wholeBlocks(start.slice(0, Math.max(0, end)))
  if (lines.length >= MIN_NOTES_CHARS) return lines + MORE
  // In a code block there's no good place to stop, so only what comes before it stays.
  const last = wholeBlocks(start) === start.trimEnd() ? wholeWords(start.slice(end + 1)) : ''
  if (last) return `${start.slice(0, end + 1)}${last}…`
  return lines ? lines + MORE : `${start.trimEnd()}…`
}

/** Lines without a code block whose end is missing, nor a heading left with nothing under it. */
function wholeBlocks(text: string) {
  const lines = text.split('\n')
  let open: { at: number; fence: string } | undefined
  lines.forEach((line, at) => {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (!fence) return
    if (!open) open = { at, fence }
    else if (fence.startsWith(open.fence)) open = undefined
  })
  const kept = lines.slice(0, open?.at)
  while (kept.length && /^\s*(#{1,6}\s.*)?$/.test(kept.at(-1)!)) kept.pop()
  return kept.join('\n').trimEnd()
}

/** A line up to its last whole word, stopping before a link, code or bold text whose end is missing. */
function wholeWords(line: string) {
  let words = line.slice(0, Math.max(0, line.search(/\s\S*$/)))
  for (const mark of ['`', '**']) if (words.split(mark).length % 2 === 0) words = words.slice(0, words.lastIndexOf(mark))
  words = words.replace(/!?\[[^\][]*(\]\([^)]*)?$/, '').trimEnd()
  // A bullet or number with nothing after it says nothing.
  return /^\s*([-*+]|\d+[.)])?$/.test(words) ? '' : words
}

// Only what Kothar uses of GitHub's answer, and only links that stay on GitHub.
export function releaseOf(value: unknown, repo: string): Release {
  const release = value as { tag_name?: unknown; assets?: unknown; body?: unknown }
  if (typeof release?.tag_name !== 'string' || !Array.isArray(release.assets)) {
    throw new Error(`GitHub's answer about ${repo}'s latest release isn't one Kothar can read`)
  }
  const assets = release.assets.flatMap((raw): Asset[] => {
    const a = raw as { name?: unknown; size?: unknown; browser_download_url?: unknown; url?: unknown; digest?: unknown }
    const { name, size, browser_download_url: download, url: api } = a
    if (typeof name !== 'string' || typeof size !== 'number') return []
    if (typeof download !== 'string' || !download.startsWith(`https://github.com/${repo}/releases/download/`)) return []
    if (typeof api !== 'string' || !api.startsWith(`${GITHUB_API}/repos/${repo}/releases/assets/`)) return []
    const hash = typeof a.digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(a.digest)?.[1] : undefined
    return [{ name, size, download, api, ...(hash && { sha256: hash }) }]
  })
  return { tag: release.tag_name, assets, ...trimNotes(release.body) }
}
