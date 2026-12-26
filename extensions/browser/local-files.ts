// Which files on this computer a space's tabs may show. A local page can load any other local file and an agent reads
// what a tab shows, so one page opened is every file on the disk unless something holds it back. Pages in the space's own
// folders (what its agents build) open without asking; any other file only once the user said yes to it. quiet.ts stops
// the rest as the page asks for them.
import { realpathSync } from 'node:fs'
import { dirname, extname, isAbsolute, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

// What a browser shows as a page, and what a page is made of. Not every file in the folders: a .env or a key there still
// needs a yes.
const PAGES = new Set(['.html', '.htm', '.xhtml', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp', '.pdf'])
const PARTS = new Set([...PAGES, '.css', '.js', '.mjs', '.wasm', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.mp3', '.ogg', '.wav'])

export type LocalFiles = {
  // Whether this file: address opens without asking.
  opens(url: string): boolean
  // The user said yes to it: it opens from now on, with what lies beside it that it's made of.
  give(url: string): void
  // Whether a tab may load it: as a document of its own (the tab's, or a frame's), or as part of a page.
  loads(url: string, document: boolean): boolean
}

/** The address a view-source: one shows, or the address itself; undefined when it isn't one. */
export function addressIn(address: string): URL | undefined {
  try {
    let url = new URL(address)
    while (url.protocol === 'view-source:') url = new URL(url.href.slice('view-source:'.length))
    return url
  } catch {
    return undefined
  }
}

/** The path a file: address names, as it's written; undefined for any other address. */
export function pathIn(address: string): string | undefined {
  const url = addressIn(address)
  if (url?.protocol !== 'file:') return undefined
  try {
    return fileURLToPath(url)
  } catch {
    return url.href
  }
}

// Where a path really is, links followed; undefined when it isn't there.
const real = (path: string | undefined) => {
  try {
    return path === undefined ? undefined : realpathSync(path)
  } catch {
    return undefined
  }
}

const inside = (folder: string | undefined, path: string) => {
  if (!folder) return false
  const way = relative(folder, path)
  return !!way && way.split(/[\\/]/)[0] !== '..' && !isAbsolute(way)
}

export function createLocalFiles(folders: () => string[]): LocalFiles {
  // Files the user said yes to, by where they really are.
  const given = new Set<string>()
  const isKind = (kinds: Set<string>, path: string) => kinds.has(extname(path).toLowerCase())
  const inFolders = (path: string) => folders().some((folder) => inside(real(folder), path))
  const opens = (url: string) => {
    const path = real(pathIn(url))
    return !!path && isKind(PAGES, path) && inFolders(path)
  }
  return {
    opens,
    give(url) {
      const path = real(pathIn(url))
      if (path) given.add(path)
    },
    loads(url, document) {
      const path = real(pathIn(url))
      if (!path) return false
      if (given.has(path)) return true
      if (document) return opens(url)
      return isKind(PARTS, path) && (inFolders(path) || [...given].some((file) => inside(dirname(file), path)))
    },
  }
}
