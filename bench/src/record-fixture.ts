// npm run record:fixture: plays the scripted conversation once in a fresh copy of the project, running each tool call
// for real, and freezes it as fixtures/conversation.jsonl in Kothar's chat-log entry shapes. No model is called; the
// replies are the script's. Run it again only when the script changes: the replay reads the frozen file.
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GIT_ENV, writeProject } from './project.ts'
import { HARD_FACTS, hardRecallScenario, hardRecallTurns } from './hardrecall.ts'
import { MARATHON_FACTS, marathonRecallTurns, marathonScenario } from './marathon.ts'
import { FACTS, recallTurnOf, scenario, type Fact, type Step, type Turn } from './scenario.ts'

export type FixtureEntry =
  | { turn: number; type: 'user.message'; text: string; at: string }
  | { turn: number; type: 'tool.started'; toolId: string; name: string; input: Record<string, string>; at: string }
  | { turn: number; type: 'tool.completed'; toolId: string; output: string; isError: boolean; at: string }
  | { turn: number; type: 'text.completed'; text: string; at: string }

const START = Date.parse('2026-12-01T09:00:00Z')

function run(dir: string, step: Step): { name: string; input: Record<string, string>; output: string; isError: boolean } {
  const path = (p: string) => join(dir, p)
  switch (step.tool) {
    case 'Bash': {
      try {
        const output = execSync(step.command, { cwd: dir, shell: '/bin/sh', env: { ...process.env, ...GIT_ENV, NO_COLOR: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        return { name: 'Bash', input: { command: step.command }, output: output.trimEnd(), isError: false }
      } catch (error: any) {
        return { name: 'Bash', input: { command: step.command }, output: `${error.stdout ?? ''}${error.stderr ?? ''}`.trimEnd() + `\n(exit code ${error.status})`, isError: true }
      }
    }
    case 'Read': {
      const text = readFileSync(path(step.path), 'utf8')
      const numbered = text.replace(/\n$/, '').split('\n').map((line, i) => `${String(i + 1).padStart(6)}\t${line}`).join('\n')
      return { name: 'Read', input: { file_path: step.path }, output: numbered, isError: false }
    }
    case 'Write': {
      const existed = existsSync(path(step.path))
      writeFileSync(path(step.path), step.content)
      const output = existed ? `The file ${step.path} has been updated.` : `File created successfully at: ${step.path}`
      return { name: 'Write', input: { file_path: step.path, content: step.content }, output, isError: false }
    }
    case 'Edit':
    case 'Append': {
      const text = readFileSync(path(step.path), 'utf8')
      let old: string
      let replacement: string
      if (step.tool === 'Edit') {
        old = step.old
        replacement = step.new
      } else {
        // The file's last three lines, as an agent would anchor an edit at the end (more, until they're unique).
        const all = text.trimEnd().split('\n')
        let n = 3
        do old = all.slice(-n++).join('\n')
        while (text.split(old).length > 2 && n <= all.length)
        replacement = old + '\n' + step.text.replace(/\n$/, '')
      }
      const count = text.split(old).length - 1
      if (count !== 1) throw new Error(`Edit of ${step.path}: old text found ${count} times:\n${old}`)
      writeFileSync(path(step.path), text.replace(old, () => replacement))
      return { name: 'Edit', input: { file_path: step.path, old_string: old, new_string: replacement }, output: `The file ${step.path} has been updated successfully.`, isError: false }
    }
  }
}

export function recordConversation(turns: Turn[]): FixtureEntry[] {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-bench-fixture-'))
  rmSync(dir, { recursive: true })
  writeProject(dir)
  const entries: FixtureEntry[] = []
  let minute = 0
  const at = () => new Date(START + minute++ * 60_000).toISOString()
  try {
    turns.forEach((turn, t) => {
      entries.push({ turn: t, type: 'user.message', text: turn.user, at: at() })
      const outputs: string[] = []
      turn.steps.forEach((step, s) => {
        const toolId = `t${t}-${s}`
        const done = run(dir, step)
        if (done.isError && step.tool !== 'Bash') throw new Error(`turn ${t} step ${s} failed`)
        outputs.push(done.output)
        entries.push({ turn: t, type: 'tool.started', toolId, name: done.name, input: done.input, at: at() })
        entries.push({ turn: t, type: 'tool.completed', toolId, output: done.output, isError: done.isError, at: at() })
      })
      entries.push({ turn: t, type: 'text.completed', text: turn.reply(outputs), at: at() })
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return entries
}

// The short session (38 turns), the long one (the same, plus rounds of follow-ups, past where Kothar summarizes), the
// marathon (2,000 turns, src/marathon.ts) and the hard-recall chat (500 turns, src/hardrecall.ts). The last two are
// opt-in in the replay, as they need their own recorded model calls.
export type FixtureSpec = { turns: () => Turn[]; facts: Fact[]; recallTurns: () => Record<string, number> }
export const FIXTURES: Record<'short' | 'long' | 'marathon' | 'hardrecall', FixtureSpec> = {
  short: { turns: () => scenario(0), facts: FACTS, recallTurns: () => recallTurnOf(0) },
  long: { turns: () => scenario(30), facts: FACTS, recallTurns: () => recallTurnOf(30) },
  marathon: { turns: marathonScenario, facts: MARATHON_FACTS, recallTurns: marathonRecallTurns },
  // The hard-recall chat (500 turns, src/hardrecall.ts): detail-heavy facts, graded on recorded answers. Opt-in too.
  hardrecall: { turns: hardRecallScenario, facts: HARD_FACTS, recallTurns: hardRecallTurns },
}
export type FixtureName = keyof typeof FIXTURES
export const fixtureUrl = (name: FixtureName) => new URL(`../fixtures/${name}.jsonl`, import.meta.url)

if (import.meta.main) {
  // npm run record:fixture [-- name ...]: all of them, or the ones named.
  const names = process.argv.slice(2).length ? (process.argv.slice(2) as FixtureName[]) : (Object.keys(FIXTURES) as FixtureName[])
  for (const name of names) {
    const entries = recordConversation(FIXTURES[name].turns())
    writeFileSync(fixtureUrl(name), entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    const errors = entries.filter((e) => e.type === 'tool.completed' && e.isError)
    const chars = (types: string[]) => entries.filter((e) => types.includes(e.type)).reduce((sum, e) => sum + JSON.stringify(e).length, 0)
    const turns = entries.filter((e) => e.type === 'user.message').length
    console.log(`${name}: ${turns} turns, ${entries.length} entries, conversation ${chars(['user.message', 'text.completed'])} chars, tools ${chars(['tool.started', 'tool.completed'])} chars, ${errors.length} failed commands`)
    for (const e of errors) console.log(e)
  }
}
