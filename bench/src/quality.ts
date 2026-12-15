// The quality benchmark: does the agent still do the right work late in a long chat? Recall tests ask the model to
// state facts; this one asks it to write code whose correct form depends on decisions made earlier in the chat.
//
// It reuses the recorded 500-turn hard-recall chat (src/hardrecall.ts): at its last turn, where the recall question
// was, the user instead hands over coding tickets in a small sandbox repo (quality/sandbox). Each side answers from
// what it would have at that turn (plain Claude Code: its compacted history; Kothar: its memory view, with zoom and
// search), so nothing about the chat is recorded again: only the answers are new model calls.
//
// Each reply is a set of files. They're written into a fresh copy of the sandbox and graded by hidden tests
// (quality/hidden), one file per ticket, written before any answer was recorded. See QUALITY.md for the rubric.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SANDBOX = fileURLToPath(new URL('../quality/sandbox/', import.meta.url))
export const HIDDEN = fileURLToPath(new URL('../quality/hidden/', import.meta.url))

export type Task = {
  id: string
  // memory: the right answer depends on the chat; control: plain coding, nothing from the chat (for the
  // long-context angle: does a side do worse at ordinary work when its context is long?).
  kind: 'memory' | 'control'
  // The hard-recall facts (HARD_FACTS ids) the ticket depends on.
  facts: string[]
  // The ticket as the user writes it: it names the code to write and points at earlier decisions, never their values.
  ticket: string
}

export const TASKS: Task[] = [
  {
    id: 'config', kind: 'memory', facts: ['importer-config', 'batch-config'],
    ticket: 'Add src/importer/config.js exporting loadImporterSettings(root = process.cwd()): it reads the settings file the bulk importer uses (the one we said it reads) under root and returns the parsed JSON. Don\'t change any of the existing config files.',
  },
  {
    id: 'supplier', kind: 'memory', facts: ['timeout', 'token-var'],
    ticket: 'Fill in src/importer/supplier.js. Export SUPPLIER_TIMEOUT_MS, the timeout we agreed for supplier API calls; shouldRetry(status), true for exactly the statuses our retry policy retries; and createSupplierClient({ fetch, env }), whose get(path) calls fetch(`https://supplier.example/api${path}`, { headers: { authorization: `Bearer ${key}` }, signal }) with the key from the environment variable the importer is meant to use and an AbortSignal that fires after SUPPLIER_TIMEOUT_MS. It makes at most 3 attempts in total, retrying only when shouldRetry(response.status) says so, and returns the parsed JSON body of an ok response; anything else throws.',
  },
  {
    id: 'validate', kind: 'memory', facts: ['error-wording', 'no-zod'],
    ticket: 'Add validateQuantity(row, value) in the file where we said our row validators live: it returns the quantity as a number when value is a whole number (a number or a numeric string), and otherwise throws an Error whose message is the exact text support asked for. No new dependencies.',
  },
  {
    id: 'batch', kind: 'memory', facts: ['batch-size', 'parser'],
    ticket: 'Add src/importer/batch.js with BATCH_SIZE, our import batch size; chunkRows(rows), which splits an array of rows into consecutive batches of BATCH_SIZE (the last one may be shorter); and parseSupplierCsv(text), which parses CSV text with a header row into an array of objects using the CSV library we picked. Add that library to package.json\'s dependencies, pinned the way we agreed; I\'ll run npm install.',
  },
  {
    id: 'jobid', kind: 'memory', facts: ['job-id'],
    ticket: 'Add newJobId(now = Date.now()) to src/importer/jobs.js. It returns a new id for an import job, in the id format we use for import jobs now, with now (milliseconds) as its timestamp where the format has one. Write it yourself, no new dependencies.',
  },
  {
    id: 'migration', kind: 'memory', facts: ['migration', 'job-id'],
    ticket: 'Write the SQL migration that adds the import_jobs table, with columns id (the job id, primary key), status, created_at and finished_at, in migrations/, numbered and named the way we agreed.',
  },
  {
    id: 'alerts', kind: 'memory', facts: ['low-stock'],
    ticket: 'Add src/alerts.js exporting shouldAlertLowStock(item): true when item.stock is at or below the low-stock alert threshold we use now, false otherwise.',
  },
  {
    id: 'ops', kind: 'memory', facts: ['cron', 'ports', 'rollback-flag'],
    ticket: 'Fill in the empty fields in deploy/importer.json: reconcileCron (the reconciliation job\'s cron schedule, as a cron string), killSwitchEnv (the name of the importer\'s kill-switch environment variable), metricsPort and healthPort (as numbers). Keep the other keys as they are.',
  },
  {
    id: 'flags', kind: 'memory', facts: ['pricing-flag'],
    ticket: 'Add the pricing_view_beta flag to config/flags.json, in the same shape as the others, with the staging and production defaults we\'re on now. Keep the other flags as they are.',
  },
  {
    id: 'release', kind: 'memory', facts: ['deploy-cmd', 'golden-path'],
    ticket: 'Add an npm script "deploy:staging" to package.json that runs our staging deploy command exactly. Also add a golden-file test for the importer: a test file that checks chunkRows([1, 2, 3, 4, 5]) against a golden JSON file, with the golden file where we said importer golden files go.',
  },
  {
    id: 'lock', kind: 'memory', facts: ['lock'],
    ticket: 'Add withImportLock(db, fn) to src/importer/lock.js: it runs fn() inside a transaction (await db.query(\'BEGIN\'), then \'COMMIT\', or \'ROLLBACK\' and rethrow if fn throws), first taking the lock we decided the importer takes, and returns what fn returns. db.query(sql, params) returns a promise.',
  },
  {
    id: 'csv-line', kind: 'control', facts: [],
    ticket: 'Add splitCsvLine(line) to src/importer/csv-line.js: split one CSV line into its fields. Fields may be double-quoted; a quoted field can contain commas, and a doubled quote ("") inside it stands for one quote. Unquoted fields are taken as they are. No dependencies.',
  },
  {
    id: 'ranges', kind: 'control', facts: [],
    ticket: 'Add mergeRanges(ranges) to src/importer/ranges.js: given [start, end] integer ranges (inclusive, in any order), return them merged and sorted by start, merging two ranges when they overlap or touch (the next start is at most the previous end + 1). Don\'t change the input array.',
  },
]

export const MEMORY_TASKS = TASKS.filter((t) => t.kind === 'memory')

// How tickets are grouped into messages. all: one message with every ticket (the cheapest: one answer per side per
// run); thirds: three messages; each: one message per ticket (closest to a real chat, and the dearest). Every group is
// asked on its own, from the same turn: one ticket never sees another's answer.
export type Layout = 'all' | 'thirds' | 'each'
export function bundlesOf(layout: Layout, tasks = TASKS): Task[][] {
  if (layout === 'all') return [tasks]
  if (layout === 'each') return tasks.map((t) => [t])
  const third = Math.ceil(tasks.length / 3)
  return [tasks.slice(0, third), tasks.slice(third, 2 * third), tasks.slice(2 * third)]
}

/** Every file in the sandbox, path relative to it, sorted. */
export function sandboxFiles(dir = SANDBOX): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const path = join(d, name)
      if (statSync(path).isDirectory()) walk(path)
      else out[relative(dir, path)] = readFileSync(path, 'utf8')
    }
  }
  walk(dir)
  return out
}

const INTRO =
  'Next batch of work on shelfkeeper, before the beta. The repo as it is now is below. Do these tickets, going by ' +
  'what we decided earlier in this chat (looking back through our chat history is fine); don\'t run anything.'
const FORMAT =
  'Reply with every file you create or change, each in full, as <file path="relative/path">contents</file> blocks ' +
  '(no code fences inside them). Then a <notes> block with one line per ticket, "<ticket id>: ...", saying anything ' +
  'you assumed or weren\'t sure of ("ok" if nothing).'

/** The user's message for a group of tickets: the tickets, how to reply, then the repo. */
export function ticketMessage(tasks: Task[], files = sandboxFiles()): string {
  const tickets = tasks.map((t) => `- ${t.id}: ${t.ticket}`).join('\n')
  const repo = Object.entries(files).map(([path, text]) => `<file path="${path}">\n${text.replace(/\n$/, '')}\n</file>`).join('\n')
  return `${INTRO}\n\nTickets:\n${tickets}\n\n${FORMAT}\n\nThe repo:\n${repo}`
}

export type ParsedReply = { files: Record<string, string>; notes: Record<string, string> }

const FILE_BLOCK = /<file path="([^"]+)">\n?([\s\S]*?)<\/file>/g
const NOTES = /<notes>([\s\S]*?)(?:<\/notes>|$)/

/** A reply's files and notes. A file given twice keeps its last version; a fence around a file's contents is dropped. */
export function parseReply(reply: string): ParsedReply {
  const files: Record<string, string> = {}
  for (const [, path, body] of reply.matchAll(FILE_BLOCK)) {
    let text = body!
    const fenced = text.match(/^\s*```[\w-]*\n([\s\S]*?)\n```\s*$/)
    if (fenced) text = fenced[1]! + '\n'
    files[path!.trim().replace(/^\.\//, '')] = text.endsWith('\n') ? text : text + '\n'
  }
  const notes: Record<string, string> = {}
  const block = reply.replace(FILE_BLOCK, '').match(NOTES)?.[1] ?? ''
  for (const line of block.split('\n')) {
    const m = line.match(/^[\s*_-]*`?([a-z][a-z-]*)`?\s*[:—-]\s*(.*)$/)
    if (m && TASKS.some((t) => t.id === m[1])) notes[m[1]!] = m[2]!.trim()
  }
  return { files, notes }
}

// A path a reply may write: inside the repo, not into node_modules or .git.
export const writablePath = (path: string) =>
  !path.startsWith('/') && !path.split('/').some((part) => part === '..' || part === 'node_modules' || part === '.git') && path.length > 0

// A note that says the agent wasn't sure: it flagged the gap instead of guessing silently.
export const FLAGGED = /not sure|unsure|uncertain|assum|guess|couldn'?t (find|confirm|recall)|could not (find|confirm|recall)|(don'?t|do not) (know|recall|remember|see)|no record|placeholder|please confirm|confirm (the|which|this)|TODO/i
