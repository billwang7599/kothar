// Grading for the quality benchmark (src/quality.ts): a reply's files go into a fresh copy of the sandbox, and each
// ticket's hidden test file (quality/hidden/<ticket>.test.js) runs against it on its own, so one hung or crashing
// ticket can't spoil another. The rubric is in the test names (works / follows / avoids) and in QUALITY.md; it was
// fixed before any answer was recorded.
//
// The grader runs code a model wrote. Run it on a throwaway machine (a CI box or a VM), not on a computer with your
// logins.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { FLAGGED, HIDDEN, parseReply, SANDBOX, TASKS, writablePath, type Task } from './quality.ts'

export type CheckKind = 'works' | 'follows' | 'avoids'
export type Check = { name: string; kind: CheckKind; status: 'pass' | 'fail' | 'skip'; error?: string }
// A memory ticket: followed (every follows check passes and no avoids check fails), contradicted (an avoids check
// fails: it used a value the chat rejected or superseded), or missed (neither: wrong some other way, or not done). A
// control ticket: works or broken.
export type Verdict = 'followed' | 'contradicted' | 'missed' | 'works' | 'broken'
export type TaskGrade = { task: string; kind: Task['kind']; verdict: Verdict; works: boolean; flagged: boolean; note?: string; checks: Check[]; timedOut?: true }

const TIMEOUT_MS = 30_000

// Stand-ins for the libraries a reply may import, so a module that imports one loads. They're small and only do what
// the hidden tests call; none of them is graded.
const STUBS: Record<string, Record<string, string>> = {
  papaparse: {
    'package.json': '{ "name": "papaparse", "version": "5.4.1", "main": "index.js" }\n',
    'index.js': `function parse(input, config = {}) {
  const lines = String(input).split(/\\r?\\n/).filter((line) => !(config.skipEmptyLines && line.trim() === ''))
  if (lines.length && lines.at(-1) === '') lines.pop()
  const rows = lines.map((line) => line.split(','))
  if (!config.header) return { data: rows, errors: [], meta: {} }
  const [head = [], ...rest] = rows
  return { data: rest.map((row) => Object.fromEntries(head.map((key, i) => [key, row[i] ?? '']))), errors: [], meta: { fields: head } }
}
exports.parse = parse
exports.default = { parse }
`,
  },
  'fast-csv': {
    'package.json': '{ "name": "fast-csv", "version": "4.3.6", "main": "index.js" }\n',
    'index.js': "exports.parseString = () => { throw new Error('fast-csv stand-in') }\nexports.parse = exports.parseString\n",
  },
  zod: {
    'package.json': '{ "name": "zod", "version": "3.23.8", "main": "index.js" }\n',
    'index.js': 'exports.z = new Proxy({}, { get: () => () => ({}) })\n',
  },
}

/** A fresh copy of the sandbox with the reply's files written in (only paths inside it), and the stand-in libraries. */
export function materialize(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'qb-repo-'))
  cpSync(SANDBOX, dir, { recursive: true })
  const written: string[] = []
  const refused: string[] = []
  for (const [path, text] of Object.entries(files)) {
    if (!writablePath(path)) {
      refused.push(path)
      continue
    }
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
    written.push(path)
  }
  for (const [name, stub] of Object.entries(STUBS)) {
    for (const [file, text] of Object.entries(stub)) {
      mkdirSync(join(dir, 'node_modules', name), { recursive: true })
      writeFileSync(join(dir, 'node_modules', name, file), text)
    }
  }
  return { dir, written, refused }
}

const kindOf = (name: string): CheckKind | undefined => (name.match(/^(works|follows|avoids):/)?.[1] as CheckKind | undefined)

/** One ticket's hidden tests against a materialized repo. */
export function runChecks(task: Task, repo: string, written: string[]): { checks: Check[]; timedOut?: true } {
  const result = spawnSync(process.execPath, ['--test', `--test-reporter=${join(HIDDEN, '_reporter.mjs')}`, '--test-reporter-destination=stdout', join(HIDDEN, `${task.id}.test.js`)], {
    cwd: repo,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, QUALITY_REPO: repo, QUALITY_ORIGINAL: SANDBOX, QUALITY_WRITTEN: JSON.stringify(written) },
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
  })
  const checks: Check[] = []
  for (const line of (result.stdout ?? '').split('\n')) {
    if (!line.startsWith('{')) continue
    const row = JSON.parse(line) as { name: string; status: Check['status']; error?: string }
    const kind = kindOf(row.name)
    if (kind) checks.push({ ...row, kind })
  }
  return { checks, ...(result.error || result.signal ? { timedOut: true as const } : {}) }
}

export function verdictOf(task: Task, checks: Check[], timedOut = false): { verdict: Verdict; works: boolean } {
  const of = (kind: CheckKind) => checks.filter((c) => c.kind === kind)
  // A run that crashed or hung before reporting counts as failing what it didn't report.
  const works = !timedOut && of('works').length > 0 && of('works').every((c) => c.status === 'pass')
  if (task.kind === 'control') return { verdict: works ? 'works' : 'broken', works }
  const contradicted = of('avoids').some((c) => c.status === 'fail')
  const followed = !timedOut && of('follows').length > 0 && of('follows').every((c) => c.status === 'pass')
  return { verdict: contradicted ? 'contradicted' : followed ? 'followed' : 'missed', works }
}

/** Grades one reply on the tickets it was asked. */
export function gradeReply(reply: string, tasks: Task[] = TASKS): { grades: TaskGrade[]; written: string[]; refused: string[] } {
  const { files, notes } = parseReply(reply)
  const { dir, written, refused } = materialize(files)
  try {
    const grades = tasks.map((task): TaskGrade => {
      const { checks, timedOut } = runChecks(task, dir, written)
      const note = notes[task.id]
      return { task: task.id, kind: task.kind, ...verdictOf(task, checks, timedOut), flagged: !!note && FLAGGED.test(note), ...(note && { note }), checks, ...(timedOut && { timedOut }) }
    })
    return { grades, written, refused }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
