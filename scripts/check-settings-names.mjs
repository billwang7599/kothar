// Fails when a doc names a place in Settings ("Settings → Agents → Workers") that the app doesn't have. Pages come
// from settings.tsx's PAGES and the extensions' names; what's on a page comes from the strings in the code that draws it.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const ui = join(root, 'packages/ui/src')
// Pages another subagent is rewriting; listed in the output, so they aren't forgotten.
const UNCHECKED = []

const read = (path) => readFileSync(path, 'utf8')

/** Every name a file could show: quoted strings, JSX text, and one-line template strings that start with words
 * (each ${…} matching a few words). Each kind is read on its own, so a stray quote can't hide the rest. */
const stringsOf = (source) => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
  const kinds = [/'((?:[^'\\\n]|\\.)+)'/g, /"((?:[^"\\\n]|\\.)+)"/g, /`([^`\n]+)`/g, />([^<>{}]+)[<{]/g]
  return kinds
    .flatMap((kind) => [...code.matchAll(kind)].map((m) => m[1].replace(/\\(.)/g, '$1').replace(/\s+/g, ' ').trim()))
    .filter((text) => text && !text.startsWith('${'))
}

/** A file and the files it takes components from: in its own folder all the way down, elsewhere one step. */
const filesFrom = (file, home = dirname(file), seen = new Set()) => {
  if (seen.has(file) || !existsSync(file)) return seen
  seen.add(file)
  for (const [, names, spec] of read(file).matchAll(/^import \{([^}]*)\} from '(\.[^']+)'/gm)) {
    if (!/\b(?<!type )[A-Z][a-z]\w*\b/.test(names)) continue
    if (dirname(file) === home) filesFrom(resolve(dirname(file), spec), home, seen)
  }
  return seen
}

const namesIn = (files) => [...files].flatMap((f) => stringsOf(read(f)))

const settingsSource = read(join(ui, 'settings.tsx'))
const importOf = (name) => {
  const m = settingsSource.match(new RegExp(`^import \\{[^}]*\\b${name}\\b[^}]*\\} from '(\\./[^']+)'`, 'm'))
  return m && join(ui, m[1])
}
const pagesBlock = settingsSource.slice(settingsSource.indexOf('const PAGES'), settingsSource.indexOf('] as const'))
const pages = pagesBlock.split(/\n  \{\n/).slice(1).map((block) => ({
  title: block.match(/title: '([^']+)'/)[1],
  names: [
    ...stringsOf(block),
    ...namesIn(new Set([...block.matchAll(/<([A-Z]\w*)/g)].flatMap(([, component]) => [...filesFrom(importOf(component))]))),
  ],
}))
const extensionPage = namesIn(filesFrom(join(ui, 'settings/extensions.tsx')))
// The parts of Kothar with a page of their own, by extension id, and the page that holds the rest as sections.
const OWN_PAGE_IDS = [...(read(join(ui, 'settings/search.ts')).match(/OWN_PAGES = \{([^}]*)\}/)?.[1] ?? '').matchAll(/(\w+):/g)].map(([, id]) => id)
const partsPage = pages.find((p) => p.title === 'Agents')
for (const dir of readdirSync(join(root, 'extensions'), { withFileTypes: true })) {
  const index = join(root, 'extensions', dir.name, 'index.ts')
  if (!dir.isDirectory() || !existsSync(index)) continue
  const source = read(index)
  const own = readdirSync(join(root, 'extensions', dir.name)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  // The name as a string, or as a constant one of the extension's own files sets (export const MEMORY_NAME = '…').
  const named = source.match(/^\s*id: [^,\n]+,\s*name: (?:'([^']+)'|([A-Z_]+)),/m)
  const constant = (ident) =>
    own.map((f) => read(join(root, 'extensions', dir.name, f)).match(new RegExp(`^export const ${ident} = '([^']+)'`, 'm'))?.[1]).find(Boolean)
  const name = named?.[1] ?? (named?.[2] && constant(named[2]))
  if (!name) continue
  const names = [...own.flatMap((f) => stringsOf(read(join(root, 'extensions', dir.name, f)))), ...extensionPage]
  // A part of Kothar has a Settings page of its own (OWN_PAGES: Settings → Memory, Settings → Plan) or is a section of
  // Agents (Settings → Agents → Reconnect); only a community extension is under Extensions.
  const ownPage = pages.find((p) => !p.extension && p.title === name)
  if (ownPage) ownPage.names.push(...names)
  else if (!OWN_PAGE_IDS.includes(dir.name)) partsPage.names.push(name, ...names)
  pages.push({ extension: true, title: name, names })
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const pattern = (name) => escape(name).replace(/\\\$\\\{[^}]*\\\}/g, '[^→.,;:()]+?')
/** The longest of names that text starts with, as a whole word. */
const longestAt = (text, names) => {
  let best = ''
  for (const name of names) {
    const m = text.match(new RegExp(`^${pattern(name)}(?![\\w-])`))
    if (m && m[0].length > best.length) best = m[0]
  }
  return best
}
const ARROW = /^ ?→ ?/

/** What's left of a "Settings → …" path that names nothing, or undefined when every step exists. An extension's
 * page is named on its own or after "Extensions →". */
const badStep = (path) => {
  const word = (rest) => rest.split(/ ?→|[,.;:()]| and | or /)[0].trim().split(' ').slice(0, 3).join(' ')
  let rest = path
  const title = longestAt(rest, pages.map((p) => p.title))
  if (!title) return word(rest)
  let page = pages.find((p) => p.title === title)
  rest = rest.slice(title.length)
  while (ARROW.test(rest)) {
    rest = rest.replace(ARROW, '')
    const sub = page.title === 'Extensions' && longestAt(rest, pages.filter((p) => p.extension).map((p) => p.title))
    const step = longestAt(rest, page.names)
    if (sub && sub.length >= step.length) {
      page = pages.find((p) => p.extension && p.title === sub)
      rest = rest.slice(sub.length)
      continue
    }
    if (!step) return word(rest)
    rest = rest.slice(step.length)
  }
}

const markdown = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? markdown(path) : /\.mdx?$/.test(entry.name) ? [path] : []
  })
const docs = [
  join(root, 'README.md'),
  join(root, 'CONTRIBUTING.md'),
  // Contributor docs moved out of CONTRIBUTING.md (decisions, performance, releasing, testing), not plans or audits.
  ...readdirSync(join(root, 'docs'), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => join(root, 'docs', e.name)),
  ...markdown(join(root, 'website/src/content/docs')),
  ...markdown(join(root, 'extension-documentation')),
]

let checked = 0
const bad = []
for (const file of docs) {
  const name = relative(root, file)
  if (UNCHECKED.includes(name)) continue
  // The text with bold marks and line breaks gone, and each character's line number, so a path can wrap.
  let text = ''
  const lineOf = []
  let line = 1
  let fenced = false
  for (const raw of read(file).split('\n')) {
    if (/^\s*```/.test(raw)) fenced = !fenced
    const piece = fenced ? '' : raw.replaceAll('**', '').trim() + ' '
    text += piece
    for (let i = 0; i < piece.length; i++) lineOf.push(line)
    line++
  }
  // Another app's Settings, such as "the repo's Settings → Secrets", isn't Kothar's.
  for (const m of text.matchAll(/(?<!\w['’]s )\bSettings ?→ ?/g)) {
    checked++
    const step = badStep(text.slice(m.index + m[0].length))
    if (step !== undefined) bad.push(`${name}:${lineOf[m.index]}: ${step}`)
  }
}

for (const page of UNCHECKED) console.log(`note ${page} isn't checked yet`)
if (bad.length) {
  console.error(`${bad.length} of ${checked} Settings paths name a place Settings doesn't have:\n${bad.join('\n')}`)
  process.exit(1)
}
console.log(`${checked} Settings paths, all found in the app`)
