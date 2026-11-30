// Type-checks every TypeScript sample in extension-documentation/ as a reader would copy it, against the extension API.
// A sample whose fence follows a line starting "Excerpt from [" is part of a longer file, so it's skipped.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { descriptionDrift } from '../website/src/lib/build-docs.mjs'

const root = resolve(import.meta.dirname, '..')
const docs = join(root, 'extension-documentation')
const api = join(root, 'packages/extension-api/index.ts')
const EXCERPT = /^Excerpt from \[/
// Pages whose fragments aren't marked or made whole yet; listed in the output, so they aren't forgotten.
const UNCHECKED = []
// A sample that is only an extension's fields, such as `requires: ['browser']`, would parse as a labelled statement and
// check nothing, so it's checked inside an Extension instead.
const MEMBERS = /^[A-Za-z_$][\w$]*\??:/
const MEMBERS_OPEN = ["import type { Extension } from '@kothar/extension-api'", 'export default {']
const MEMBERS_CLOSE = '} satisfies Partial<Extension>'

// panels.md's icon rows, each with the renderer's map it must name exactly: the row is the first table row starting so.
const ICON_ROWS = [
  { row: '| `icon` | Optional. The panel', map: 'packages/ui/src/panel-icons.tsx' },
  { row: '| `icon` | `pin`', map: 'packages/ui/src/chat/message-actions.tsx' },
  { row: '| `icon?` | One of', map: 'packages/ui/src/chat/mode-picker.tsx', skip: ['none'] },
]

/** Icon names a row of panels.md lists and its renderer map doesn't draw, or the other way round. */
function iconDrift() {
  const panels = readFileSync(join(docs, 'reference/panels.md'), 'utf8').split('\n')
  return ICON_ROWS.flatMap(({ row, map, skip = [] }) => {
    const line = panels.find((l) => l.startsWith(row))
    if (!line) return [`reference/panels.md has no row starting ${row}`]
    const named = new Set([...line.split('|')[2].matchAll(/`'?([a-z]+)'?`/g)].map((m) => m[1]))
    const body = readFileSync(join(root, map), 'utf8').match(/^const \w+: Record<[^>]+> = \{\n([\s\S]*?)^\}/m)[1]
    const drawn = new Set([...body.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]).filter((name) => !skip.includes(name)))
    return [
      ...[...drawn].filter((name) => !named.has(name)).map((name) => `reference/panels.md's ${row}… row lacks ${name}, which ${map} draws`),
      ...[...named].filter((name) => !drawn.has(name)).map((name) => `reference/panels.md's ${row}… row names ${name}, which ${map} doesn't draw`),
    ]
  })
}

const markdown = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? markdown(path) : entry.name.endsWith('.md') ? [path] : []
  })

const samples = []
let skipped = 0
for (const file of markdown(docs).sort()) {
  if (UNCHECKED.includes(relative(root, file))) continue
  const lines = readFileSync(file, 'utf8').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^(\s*)```(ts|typescript|tsx)\s*$/)
    if (!open) continue
    const end = lines.findIndex((line, j) => j > i && /^\s*```\s*$/.test(line))
    const before = lines.slice(0, i).findLast((line) => line.trim() !== '') ?? ''
    if (EXCERPT.test(before.trim())) skipped++
    else samples.push({ file: relative(root, file), line: i + 2, lang: open[2], code: lines.slice(i + 1, end).map((l) => l.slice(open[1].length)) })
    i = end
  }
}

const drift = iconDrift()
if (drift.length) {
  console.error(`${drift.join('\n')}\nFAIL the extension docs' icon lists don't match the renderer`)
  process.exit(1)
}

const missing = descriptionDrift()
if (missing.length) {
  console.error(`${missing.join('\n')}\nFAIL every extension docs page needs a wiki description in website/src/lib/build-docs.mjs`)
  process.exit(1)
}

const dir = mkdtempSync(join(tmpdir(), 'kothar-doc-samples-'))
try {
  samples.forEach((sample, n) => {
    sample.name = `sample-${n}.${sample.lang === 'tsx' ? 'tsx' : 'ts'}`
    const members = MEMBERS.test(sample.code.find((line) => line.trim() !== '') ?? '')
    sample.offset = members ? MEMBERS_OPEN.length : 0
    const lines = members ? [...MEMBERS_OPEN, ...sample.code, MEMBERS_CLOSE] : sample.code
    const code = lines.join('\n').replaceAll("'../types/extension-api.ts'", "'@kothar/extension-api'")
    writeFileSync(join(dir, sample.name), code + '\n')
  })
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }')
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      extends: join(root, 'tsconfig.base.json'),
      compilerOptions: {
        module: 'nodenext',
        moduleDetection: 'force',
        noUnusedLocals: false,
        types: ['node'],
        typeRoots: [join(root, 'node_modules/@types')],
        paths: { '@kothar/extension-api': [api] },
      },
      include: ['*.ts', '*.tsx'],
    }),
  )
  let output = ''
  try {
    execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', dir, '--pretty', 'false'], { encoding: 'utf8' })
  } catch (error) {
    output = `${error.stdout ?? ''}${error.stderr ?? ''}`
  }
  const errors = [...output.matchAll(/^.*?(sample-\d+\.tsx?)\((\d+),(\d+)\): (.*)$/gm)].map(([, name, line, column, message]) => {
    const sample = samples.find((s) => s.name === name)
    return `${sample.file}:${sample.line + Number(line) - 1 - sample.offset}:${column} ${message}`
  })
  if (errors.length || (output && !errors.length)) {
    console.error(errors.length ? errors.join('\n') : output)
    console.error(`FAIL ${errors.length} errors in the extension docs' TypeScript samples`)
    process.exit(1)
  }
  console.log(`ok   ${samples.length} TypeScript samples type-check; ${skipped} marked as excerpts skipped; the icon lists match the renderer; every page has a description`)
  for (const page of UNCHECKED) console.log(`note ${page} isn't checked yet`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
