// Fails when a doc names a place in Settings ("Settings → Agents → Workers") that the app doesn't have. Pages come
// from settings.tsx and the extensions' names; what's on a page comes from the strings in the code that draws it.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const ui = join(root, 'packages/ui/src')
// Pages another worker is rewriting; listed in the output, so they aren't forgotten.
const UNCHECKED = ['extension-documentation/reference/panels.md']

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
const groups = [...read(join(ui, 'settings/types.ts')).match(/NAV_GROUPS = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
const pagesBlock = settingsSource.slice(settingsSource.indexOf('const PAGES'), settingsSource.indexOf('] as const'))
const pages = [...pagesBlock.matchAll(/group: '([^']+)',\s*title: '([^']+)',[\s\S]*?<(\w+)/g)].map(([, group, title, component]) => ({
  group,
  title,
  names: namesIn(filesFrom(importOf(component))),
}))

const extensionPage = namesIn(filesFrom(join(ui, 'settings/extensions.tsx')))
for (const dir of readdirSync(join(root, 'extensions'), { withFileTypes: true })) {
  const index = join(root, 'extensions', dir.name, 'index.ts')
  if (!dir.isDirectory() || !existsSync(index)) continue
  const source = read(index)
  const name = source.match(/^\s*id: [^,\n]+,\s*name: '([^']+)'/m)?.[1]
  if (!name) continue
  const own = readdirSync(join(root, 'extensions', dir.name)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  pages.push({
    group: /alwaysOn: true/.test(source) ? groups[0] : groups.at(-1),
    title: name,
    names: [...own.flatMap((f) => stringsOf(read(join(root, 'extensions', dir.name, f)))), ...extensionPage],
  })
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

/** What's left of a "Settings → …" path that names nothing, or undefined when every step exists. */
const badStep = (path) => {
  const word = (rest) => rest.split(/ ?→|[,.;:()]| and | or /)[0].trim().split(' ').slice(0, 3).join(' ')
  let rest = path
  let group = longestAt(rest, groups)
  let page
  if (group) {
    rest = rest.slice(group.length)
    if (!ARROW.test(rest)) return
    rest = rest.replace(ARROW, '')
  }
  const choices = pages.filter((p) => !group || p.group === group)
  const title = longestAt(rest, choices.map((p) => p.title))
  if (!title) return word(rest)
  page = choices.find((p) => p.title === title)
  rest = rest.slice(title.length)
  while (ARROW.test(rest)) {
    rest = rest.replace(ARROW, '')
    const step = longestAt(rest, page.names)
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
