// Pictures a subagent's report links inside its own copy (worker-checkouts.ts): that copy is removed once its work is
// merged or done, which would leave the report's pictures pointing at nothing. So when it reports, each picture it
// links there is copied into the space's work folder, and the link in the report is rewritten to the copy. Only
// pictures the report itself shows (`![…](…)`), only picture types, at most MAX_CHAT_IMAGE_BYTES each.
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freeName } from './checkouts.ts'
import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES } from './file-links.ts'
import { realOr } from './folder-access.ts'
import { within } from './util.ts'

/** Where a space keeps its subagents' pictures, by subagent id, under its work folder. */
export const REPORT_PICTURES_DIR = 'subagent-pictures'

// ![alt](dest "title"), dest either <…> or without spaces.
const IMAGE = /!\[([^\]\n]*)\]\(\s*(<[^>\n]*>|[^)\s]+)((?:\s+"[^"\n]*")?)\s*\)/g

// A link's destination as a path, or undefined for one that isn't a file (the web, data:, …).
function pathOf(dest: string, home: string): string | undefined {
  let path = dest.startsWith('<') ? dest.slice(1, -1) : dest
  if (/^file:\/\//i.test(path)) {
    try {
      return fileURLToPath(path)
    } catch {
      return undefined
    }
  }
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path)) return undefined
  try {
    path = decodeURIComponent(path)
  } catch {}
  return path.replace(/^~(?=$|\/)/, home)
}

const destOf = (path: string) => (/[\s()<>]/.test(path) ? `<${path}>` : path)

/**
 * The report's text with each picture it links inside copies (the subagent's own checkouts) copied into into, and its
 * link pointing there. Relative links are looked for in each copy. Anything else is left as written.
 */
export function keepReportPictures(text: string, { copies, into, home }: { copies: string[]; into: string; home: string }) {
  const roots = copies.filter((copy) => existsSync(copy)).map(realOr)
  if (!roots.length || !text.includes('![')) return text
  const kept = new Map<string, string>()
  return text.replace(IMAGE, (whole, alt: string, dest: string, title: string) => {
    const path = pathOf(dest, home)
    if (!path || !CHAT_IMAGE_TYPES[extname(path).toLowerCase()]) return whole
    const candidates = isAbsolute(path) ? [resolve(path)] : copies.map((copy) => join(copy, path))
    for (const candidate of candidates) {
      const real = realOr(candidate)
      if (!roots.some((root) => within(real, root)) || !CHAT_IMAGE_TYPES[extname(real).toLowerCase()]) continue
      let copied = kept.get(real)
      if (!copied) {
        try {
          const stat = statSync(real)
          if (!stat.isFile() || stat.size > MAX_CHAT_IMAGE_BYTES) continue
          mkdirSync(into, { recursive: true })
          const ext = extname(real)
          const name = freeName(basename(real, ext), (n) => existsSync(join(into, n + ext))) + ext
          copied = join(into, name)
          copyFileSync(real, copied)
          kept.set(real, copied)
        } catch {
          continue
        }
      }
      return `![${alt}](${destOf(copied)}${title})`
    }
    return whole
  })
}
