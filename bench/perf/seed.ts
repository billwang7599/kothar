// Writes a throwaway main folder for the perf suite: setup done, the fake engine, and spaces of known sizes. The long
// space is 2,000 messages (1,000 turns) with Markdown, code blocks, edit diffs and shell steps, made from a fixed seed,
// so every run draws the same transcript.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SEEDED_AT } from '../seeded-at.ts'

export const LONG = { id: 'perflong', name: 'Long chat', turns: 1000 }
export const SPACES = [
  LONG,
  { id: 'perfmid', name: 'Medium chat', turns: 100 },
  { id: 'perfshort', name: 'Short chat', turns: 10 },
  ...Array.from({ length: 8 }, (_, i) => ({ id: `perfempty${i}`, name: `Space ${i + 1}`, turns: 0 })),
]

// mulberry32: a tiny seeded random, so the transcript is the same on every machine.
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = (
  'the chat scroll layout memory engine reply turn folder space window message agent setting value change test file ' +
  'build check render frame paint text line block code diff step tool shell read edit search fetch result error ' +
  'should could would makes keeps moves loads draws holds waits starts ends quickly slowly once twice again here there'
).split(' ')

function sentence(next: () => number, words: number) {
  const out = Array.from({ length: words }, () => WORDS[Math.floor(next() * WORDS.length)])
  return out.join(' ').replace(/^./, (c) => c.toUpperCase()) + '.'
}

function code(next: () => number, lines: number) {
  const body = Array.from({ length: lines }, (_, i) => {
    const n = Math.floor(next() * 1000)
    return i % 4 === 0 ? `export function step${n}(value: number) {` : i % 4 === 3 ? '}' : `  const item${n} = value * ${n} + ${i} // ${WORDS[n % WORDS.length]}`
  })
  return '```ts\n' + body.join('\n') + '\n```'
}

function reply(next: () => number, turn: number) {
  const parts = [sentence(next, 12 + Math.floor(next() * 20)), sentence(next, 10 + Math.floor(next() * 30))]
  if (turn % 2 === 0) parts.push(code(next, 6 + Math.floor(next() * 14)))
  if (turn % 3 === 0) parts.push(Array.from({ length: 4 }, () => `- ${sentence(next, 6 + Math.floor(next() * 6))}`).join('\n'))
  if (turn % 5 === 0) parts.push('| Name | Value |\n|---|---|\n| first | 1 |\n| second | 2 |')
  parts.push(sentence(next, 8 + Math.floor(next() * 12)))
  return parts.join('\n\n')
}

function diff(next: () => number, turn: number) {
  const lines: string[] = []
  for (let i = 0; i < 12; i++) {
    const n = Math.floor(next() * 1000)
    lines.push(i % 3 === 0 ? `-  const old${n} = ${n}` : i % 3 === 1 ? `+  const new${n} = ${n} + 1` : `   keep(${n})`)
  }
  const added = lines.filter((l) => l.startsWith('+')).length
  const removed = lines.filter((l) => l.startsWith('-')).length
  return [{ path: `src/file${turn % 40}.ts`, hunks: [{ oldStart: 10 + turn, newStart: 10 + turn, lines }], added, removed }]
}

export function turns(count: number, seed: number) {
  const next = random(seed)
  const start = Date.parse(SEEDED_AT)
  const entries: object[] = []
  let ms = start
  const at = () => new Date((ms += 1000)).toISOString()
  for (let turn = 0; turn < count; turn++) {
    entries.push({ at: at(), type: 'user.message', text: sentence(next, 6 + Math.floor(next() * 30)) })
    entries.push({ at: at(), type: 'turn.started' })
    if (turn % 3 === 0) {
      const toolId = `sh${turn}`
      const command = `npm test -- file${turn % 40}`
      entries.push({ at: at(), type: 'tool.started', toolId, name: 'Bash', kind: 'shell', summary: command, input: { command } })
      entries.push({ at: at(), type: 'tool.completed', toolId, output: Array.from({ length: 6 }, (_, i) => `ok ${i} ${sentence(next, 4)}`).join('\n'), isError: false })
    }
    if (turn % 4 === 1) {
      const toolId = `ed${turn}`
      const diffs = diff(next, turn)
      entries.push({ at: at(), type: 'tool.started', toolId, name: 'Edit', kind: 'edit', summary: diffs[0].path, path: diffs[0].path, input: { file_path: diffs[0].path }, diffs })
      entries.push({ at: at(), type: 'tool.completed', toolId, output: 'Edited', isError: false, diffs })
    }
    entries.push({ at: at(), type: 'text.completed', text: reply(next, turn) })
    entries.push({ at: at(), type: 'turn.completed' })
  }
  return entries
}

/** Writes the main folder at garage (which must be new or empty) and returns it. */
export function seed(garage: string, spaces: typeof SPACES = SPACES) {
  mkdirSync(join(garage, 'work'), { recursive: true })
  spaces.forEach((space, i) => {
    const dir = join(garage, 'chats', space.id)
    mkdirSync(dir, { recursive: true })
    const info = { id: space.id, name: space.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: SEEDED_AT, order: i }
    writeFileSync(join(dir, 'chat.json'), JSON.stringify(info, null, 2) + '\n')
    writeFileSync(join(dir, 'log.jsonl'), turns(space.turns, i + 1).map((e) => JSON.stringify(e) + '\n').join(''))
  })
  return garage
}
