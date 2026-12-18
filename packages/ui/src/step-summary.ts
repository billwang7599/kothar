// What a turn's folded steps did, in plain words ("Edited 2 files, ran 1 command"), in place of a bare "2 steps".
// Pure, so it's tested without a page (step-summary.test.ts).
import { deniedStep, failedStep, type Item } from './state.ts'
import { stepGroup, type StepGroup } from './tool-labels.ts'

// Which kinds of work name the row, most telling first: a change to the user's files says more than a file read.
// Only the first two that happened are named; the rest are counted.
const ORDER: StepGroup[] = ['edit', 'shell', 'subagent', 'search', 'read', 'fetch', 'browser', 'memory', 'mcp', 'other']
const NAMED = 2

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// How each kind reads, from how many steps of it there were and how many files they were about (edits and reads count
// files, so three edits of one file are "Edited 1 file").
const WORDS: Record<StepGroup, (steps: number, files: number) => string> = {
  edit: (_, files) => `edited ${plural(files, 'file', 'files')}`,
  read: (_, files) => `read ${plural(files, 'file', 'files')}`,
  shell: (n) => `ran ${plural(n, 'command', 'commands')}`,
  search: (n) => (n === 1 ? 'searched once' : `searched ${n} times`),
  fetch: (n) => `fetched ${plural(n, 'page', 'pages')}`,
  subagent: (n) => `started ${plural(n, 'subagent', 'subagents')}`,
  browser: (n) => `used the browser${n === 1 ? '' : ` ${n} times`}`,
  memory: () => 'checked memory',
  mcp: (n) => `used ${plural(n, 'tool', 'tools')}`,
  other: (n) => `used ${plural(n, 'tool', 'tools')}`,
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

/**
 * "Edited 2 files, ran 1 command", "Read 3 files, searched 2 times, 2 more steps", "Thought". Tool calls are grouped by
 * what they did and the two most telling groups named; other steps (a permission, a note) only add to the count left
 * over. Thinking is named only when it's all there was. Failed and denied calls are left out: they're counted beside it.
 */
export function stepSummary(steps: readonly Item[]): string {
  const groups = new Map<StepGroup, { steps: number; files: Set<string> }>()
  let thought = false
  let others = 0
  for (const step of steps) {
    // A failed or denied call didn't do what it says; the counts beside the summary name it.
    if (failedStep(step) || deniedStep(step)) continue
    if (step.kind === 'thinking') {
      thought = true
      continue
    }
    if (step.kind !== 'tool') {
      others++
      continue
    }
    const group = stepGroup(step.name, step.toolKind)
    const was = groups.get(group) ?? { steps: 0, files: new Set<string>() }
    was.steps++
    // The file the adapter named, else the call's summary (an edit's or read's is its path).
    was.files.add(step.path ?? step.summary)
    groups.set(group, was)
  }
  const present = ORDER.filter((group) => groups.has(group))
  if (!present.length) {
    if (!others) return thought ? 'Thought' : plural(steps.length, 'step', 'steps')
    return plural(others + (thought ? 1 : 0), 'step', 'steps')
  }
  const named = present.slice(0, NAMED).map((group) => WORDS[group](groups.get(group)!.steps, groups.get(group)!.files.size))
  const left = present.slice(NAMED).reduce((n, group) => n + groups.get(group)!.steps, 0) + others
  if (left) named.push(plural(left, 'more step', 'more steps'))
  return capital(named.join(', '))
}

const MARKS = /[*_`#>]/g

/**
 * One line of a thought still arriving, to show beside Thinking…: its newest bold heading (engines often open each
 * part of a thought with one), else its newest finished sentence, else what there is of the first. Plain text, one
 * line; empty while nothing has arrived.
 */
export function latestThought(text: string): string {
  const headings = [...text.matchAll(/\*\*([^*\n]+)\*\*/g)]
  const heading = headings.at(-1)?.[1]?.trim()
  if (heading) return heading.replace(MARKS, '').trim()
  const flat = text.replace(MARKS, '').replace(/\s+/g, ' ').trim()
  const sentences = flat.match(/[^.!?]+[.!?]+(?=\s|$)/g)
  return (sentences?.at(-1) ?? flat).trim()
}
