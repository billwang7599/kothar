// Type-checks every TypeScript sample in extension-documentation/ as a reader would copy it, against the extension API.
// A sample whose fence follows a line starting "Excerpt from [" is part of a longer file, so it's skipped.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const docs = join(root, 'extension-documentation')
const api = join(root, 'packages/extension-api/index.ts')
const EXCERPT = /^Excerpt from \[/
// Pages whose fragments aren't marked or made whole yet; listed in the output, so they aren't forgotten.
const UNCHECKED = ['extension-documentation/reference/panels.md']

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

const dir = mkdtempSync(join(tmpdir(), 'kothar-doc-samples-'))
try {
  samples.forEach((sample, n) => {
    sample.name = `sample-${n}.${sample.lang === 'tsx' ? 'tsx' : 'ts'}`
    const code = sample.code.join('\n').replaceAll("'../types/extension-api.ts'", "'@kothar/extension-api'")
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
    return `${sample.file}:${sample.line + Number(line) - 1}:${column} ${message}`
  })
  if (errors.length || (output && !errors.length)) {
    console.error(errors.length ? errors.join('\n') : output)
    console.error(`FAIL ${errors.length} errors in the extension docs' TypeScript samples`)
    process.exit(1)
  }
  console.log(`ok   ${samples.length} TypeScript samples type-check; ${skipped} marked as excerpts skipped`)
  for (const page of UNCHECKED) console.log(`note ${page} isn't checked yet`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
