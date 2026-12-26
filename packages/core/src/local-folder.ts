// A folder on this computer to install from (Install from folder): reading and checking it, writing nothing. Installing
// what's found is marketplace.ts's installLocal.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { ExtensionManifest } from '@kothar/extension-api'
import { checkExtensionManifest, checkTheme, MAX_EXTENSION_BYTES, MAX_MANIFEST_BYTES, MAX_THEME_BYTES } from './catalog-check.ts'
import { EXTENSION_MAIN, MANIFEST } from './market-release.ts'
import type { LocalItem, MarketKind } from './shared.ts'
import { messageOf } from './util.ts'

// Reads a folder an author is working on, without publishing it: an extension (manifest.json and main.mjs), or
// themes (<id>.json files in the folder or its themes/ folder). Checked whole before anything is written, so the
// user can be asked first (checkLocal) and a broken folder installs nothing.
export function readLocal(path: unknown) {
  if (typeof path !== 'string' || !isAbsolute(path.trim())) throw new Error('Pick a folder, or type its full path')
  const folder = path.trim()
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`${folder} isn't a folder`)
  if (existsSync(join(folder, MANIFEST))) {
    const bytes = readCapped(join(folder, MANIFEST), MAX_MANIFEST_BYTES)
    let manifest: ExtensionManifest
    try {
      manifest = checkExtensionManifest(JSON.parse(bytes.toString('utf8')))
    } catch (error) {
      throw new Error(`${folder}/${MANIFEST} is broken: ${messageOf(error)}`)
    }
    if (!existsSync(join(folder, EXTENSION_MAIN))) throw new Error(`${folder} has no ${EXTENSION_MAIN}. Build the extension first.`)
    const main = readCapped(join(folder, EXTENSION_MAIN), MAX_EXTENSION_BYTES)
    return { kind: 'extension' as const, folder, manifest, bytes, main }
  }
  const dirs = [folder, join(folder, 'themes')].filter((dir) => existsSync(dir) && statSync(dir).isDirectory())
  const files = dirs.flatMap((dir) => readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => join(dir, n)))
  const problems: string[] = []
  const themes = files.flatMap((file) => {
    try {
      const bytes = readCapped(file, MAX_THEME_BYTES)
      const theme = checkTheme(JSON.parse(bytes.toString('utf8')))
      if (file !== join(file, '..', `${theme.id}.json`)) throw new Error(`it must be named ${theme.id}.json`)
      return [{ bytes, theme }]
    } catch (error) {
      problems.push(`${file}: ${messageOf(error)}`)
      return []
    }
  })
  if (!themes.length) {
    throw new Error(
      problems.length
        ? `No theme in ${folder} passed the check. ${problems[0]}`
        : `${folder} has no manifest.json (an extension) or <id>.json theme files`,
    )
  }
  return { kind: 'theme' as const, folder, themes }
}

// What installLocal would install from the folder, writing nothing: for the install confirmation every item gets.
export function checkLocal(path: unknown): { kind: MarketKind; items: LocalItem[] } {
  const found = readLocal(path)
  if (found.kind === 'extension') {
    const { id, name, author, uses, background } = found.manifest
    return { kind: 'extension', items: [{ id, name, ...(author && { author }), uses: [...uses], ...(background === true && { background: true as const }) }] }
  }
  return { kind: 'theme', items: found.themes.map(({ theme: { id, name, author } }) => ({ id, name, ...(author && { author }) })) }
}

function readCapped(file: string, max: number) {
  if (statSync(file).size > max) throw new Error(`${file} is over ${max} bytes`)
  return readFileSync(file)
}
