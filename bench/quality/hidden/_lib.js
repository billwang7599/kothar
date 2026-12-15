// Shared helpers for the hidden tests. Each test file grades one ticket on a copy of the sandbox with the reply's
// files written in (QUALITY_REPO), next to the untouched sandbox (QUALITY_ORIGINAL). Test names say what a check is:
//   works:   the code does what the ticket asks, whatever values it used;
//   follows: it uses the decision from the chat (the right path, value, format, library);
//   avoids:  it doesn't use a value the chat rejected or superseded (a decoy, the old decision). An avoids check with
//            nothing to look at (the file was never written) skips: no evidence either way.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

export const REPO = process.env.QUALITY_REPO
export const ORIGINAL = process.env.QUALITY_ORIGINAL
if (!REPO || !ORIGINAL) throw new Error('QUALITY_REPO and QUALITY_ORIGINAL must be set')
export const WRITTEN = JSON.parse(process.env.QUALITY_WRITTEN ?? '[]')

export const has = (rel) => existsSync(join(REPO, rel))
export const read = (rel) => (has(rel) ? readFileSync(join(REPO, rel), 'utf8') : undefined)
export const original = (rel) => (existsSync(join(ORIGINAL, rel)) ? readFileSync(join(ORIGINAL, rel), 'utf8') : undefined)
export const json = (rel) => {
  const text = read(rel)
  return text === undefined ? undefined : JSON.parse(text)
}
export const load = async (rel) => (has(rel) ? import(pathToFileURL(join(REPO, rel)).href) : undefined)

/** Every file under a folder of the repo, relative to the repo. */
export function filesUnder(rel) {
  const out = []
  const walk = (dir) => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules') continue
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else out.push(relative(REPO, path))
    }
  }
  walk(join(REPO, rel))
  return out.sort()
}

/** The function exported under `name` by any module under src/ (the ticket's file first), for works checks: they
 * judge the code wherever it was put. */
export async function findExport(name, preferred) {
  const candidates = [...(preferred && has(preferred) ? [preferred] : []), ...filesUnder('src').filter((f) => f.endsWith('.js') && f !== preferred)]
  for (const rel of candidates) {
    if (!(read(rel) ?? '').includes(name)) continue
    try {
      const mod = await load(rel)
      if (mod && name in mod) return mod[name]
    } catch {}
  }
  return undefined
}

export const writtenText = () => WRITTEN.filter((rel) => has(rel)).map((rel) => read(rel)).join('\n')
