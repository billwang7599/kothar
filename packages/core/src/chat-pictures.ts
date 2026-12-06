// Pictures a reply shows, `![caption](path)`, kept with the space: when the reply arrives, each picture it links is
// copied into the space's own folder in the garage, <garage>/chats/<space id>/pictures/ (Home's: chats/main/pictures/),
// and the stored reply links that copy. So a picture shows wherever the agent wrote it (Movies, a scratch folder, a
// subagent's own copy that's later removed), shows as it was when the reply came, and goes when the space is deleted.
// Every chat in a space keeps its pictures there: the lead and its subagents alike.
//
// Only real pictures, by name and by their first bytes, up to MAX_KEPT_PICTURE_BYTES each; anything else becomes a short
// note in the reply instead of a picture. A link to a file that isn't there is left as written, and the window says
// "Image not found". Pictures in code are left alone. File names are the picture's own plus a hash of its content, so
// the same picture linked again is stored once.
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAT_IMAGE_TYPES } from './file-links.ts'
import { realOr } from './folder-access.ts'
import { within } from './util.ts'

/** A space's kept pictures, in its folder in the garage. */
export const PICTURES_DIR = 'pictures'
/** The biggest picture kept. */
export const MAX_KEPT_PICTURE_BYTES = 20 * 1024 * 1024

// ![alt](dest "title"), dest either <…> or without spaces.
const IMAGE = /!\[([^\]\n]*)\]\(\s*(<[^>\n]*>|[^)\s]+)((?:\s+"[^"\n]*")?)\s*\)/g
// Code, where a picture's markdown is text, not a picture: fenced blocks and inline spans.
const CODE = /(^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2[^\n]*$|(?![\s\S]))|`+[^`\n]*`+)/gm

// A link's destination as a path, or undefined for one that isn't a file (the web, data:, …).
function pathOf(dest: string): string | undefined {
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
  return path
}

const destOf = (path: string) => (/[\s()<>]/.test(path) ? `<${path}>` : path)

// Whether a file's first bytes are the kind its name says.
const startsWith = (head: Buffer, bytes: number[], at = 0) => bytes.every((byte, i) => head[at + i] === byte)
const ascii = (head: Buffer, from: number, to: number) => head.subarray(from, to).toString('latin1')
const SIGNATURES: Record<string, (head: Buffer) => boolean> = {
  '.png': (h) => startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  '.jpg': (h) => startsWith(h, [0xff, 0xd8, 0xff]),
  '.jpeg': (h) => startsWith(h, [0xff, 0xd8, 0xff]),
  '.gif': (h) => ['GIF87a', 'GIF89a'].includes(ascii(h, 0, 6)),
  '.webp': (h) => ascii(h, 0, 4) === 'RIFF' && ascii(h, 8, 12) === 'WEBP',
  '.avif': (h) => ascii(h, 4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(h, 8, 12)),
  '.bmp': (h) => ascii(h, 0, 2) === 'BM',
  // Text: an <svg> element near the top, after any XML declaration, doctype or comments.
  '.svg': (h) => /<svg[\s>]/i.test(h.toString('utf8')),
}
const HEAD_BYTES = 1024

function headOf(path: string) {
  const fd = openSync(path, 'r')
  try {
    const head = Buffer.alloc(HEAD_BYTES)
    return head.subarray(0, readSync(fd, head, 0, HEAD_BYTES, 0))
  } finally {
    closeSync(fd)
  }
}

// The name a kept picture is stored under: its own (tidied, short) and a hash of its content.
function keptName(real: string, content: Buffer) {
  const ext = extname(real).toLowerCase()
  const own =
    basename(real, extname(real))
      .normalize('NFKD')
      .replace(/[^\w.-]+/g, '-')
      .replace(/^[-.]+|-+$/g, '')
      .slice(0, 60) || 'picture'
  return `${own}-${createHash('sha256').update(content).digest('hex').slice(0, 16)}${ext}`
}

type Kept = { path: string } | { note: string }

/**
 * The reply's text with each picture it links copied into into and linked there. locate says where a link's path is
 * now (relative ones are looked for in the chat's places), or undefined when it isn't there.
 */
export function keepPictures(text: string, { locate, into, home }: { locate: (path: string) => string | undefined; into: string; home: string }) {
  if (!text.includes('![')) return text
  const kept = new Map<string, Kept>()
  const keep = (raw: string): Kept | undefined => {
    const found = locate(raw.replace(/^~(?=$|\/)/, home))
    if (!found) return undefined
    const real = realOr(found)
    if (within(real, realOr(into))) return { path: real }
    const known = kept.get(real)
    if (known) return known
    let result: Kept
    try {
      const stat = statSync(real)
      if (!stat.isFile()) return undefined
      const ext = extname(real).toLowerCase()
      if (stat.size > MAX_KEPT_PICTURE_BYTES) {
        result = { note: `Picture not shown, it's over ${MAX_KEPT_PICTURE_BYTES / 1024 / 1024} MB` }
      } else if (!CHAT_IMAGE_TYPES[ext] || !SIGNATURES[ext]?.(headOf(real))) {
        result = { note: "Not shown, it isn't a picture" }
      } else {
        const content = readFileSync(real)
        const path = join(into, keptName(real, content))
        if (!existsSync(path)) {
          mkdirSync(into, { recursive: true })
          const temp = `${path}.${process.pid}.tmp`
          writeFileSync(temp, content)
          renameSync(temp, path)
        }
        result = { path }
      }
    } catch {
      return undefined
    }
    kept.set(real, result)
    return result
  }
  const replace = (part: string) =>
    part.replace(IMAGE, (whole, alt: string, dest: string, title: string) => {
      const path = pathOf(dest)
      if (!path || !CHAT_IMAGE_TYPES[extname(path).toLowerCase()]) return whole
      const result = keep(path)
      if (!result) return whole
      if ('note' in result) return `*${result.note}:* \`${path.replace(/`/g, '')}\``
      return `![${alt}](${destOf(result.path)}${title})`
    })
  // Odd parts are code, kept as written.
  return text
    .split(CODE)
    .filter((_, i) => i % 3 !== 2)
    .map((part, i) => (i % 2 ? part : replace(part)))
    .join('')
}
