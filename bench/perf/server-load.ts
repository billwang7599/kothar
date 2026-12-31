// What the scripted engine does in a turn (server-core.ts), as text at the end of the message that starts it, and the
// saved chats the server cost check starts with. Everything is fixed, so every run does exactly the same work.
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { SEEDED_AT } from '../seeded-at.ts'
import { turns } from './seed.ts'

/** One turn's work: words streamed, tool calls made, subagents started (each doing `task`); park waits half way. */
export type Load = { words?: number; tools?: number; park?: true; spawn?: number; task?: Load }

const MARK = 'LOAD '
/** The message that makes the scripted engine do load. */
export const messageFor = (load: Load) => `Please go on with the next part of the work.\n${MARK}${JSON.stringify(load)}`

/** The load a prompt asks for: only its last line counts, as the chat's earlier messages come before it. A prompt with
 *  none (a subagent's report waking its lead) gets a short answer. */
export function loadOf(prompt: string): Load {
  const last = prompt.trimEnd().split('\n').at(-1)!
  return last.startsWith(MARK) ? (JSON.parse(last.slice(MARK.length)) as Load) : { words: 10 }
}

type Step = { type: string; [key: string]: any }

const WORDS = 'the change keeps each reply in place while the next page loads and the list stays where the reader left it '.split(/(?<= )/)

// Tool outputs of these sizes in turn, about 5 KB on average: a short command, a small file, a page of search results
// and a long test log.
export const OUTPUT_CHARS = [200, 1_000, 4_000, 16_000]
const LINE = 'src/components/list-view.tsx:128:  const visible = rows.filter((row) => row.group === current) // kept in order\n'
const OUTPUTS = OUTPUT_CHARS.map((size) => LINE.repeat(Math.ceil(size / LINE.length)).slice(0, size))

let calls = 0
/** One turn's events, without its start and end: words in replies of up to 1,000, tool calls spread evenly between them. */
export function* engineScript({ words = 0, tools = 0, park, spawn = 0, task }: Load, cwd: string): Generator<Step> {
  for (let i = 0; i < spawn; i++) yield { type: 'spawn', task: messageFor(task ?? { words: 10 }) }
  const parts = Math.max(1, Math.ceil(words / 1000), tools)
  let said = 0
  let used = 0
  for (let part = 0; part < parts; part++) {
    if (park && part === Math.floor(parts / 2)) yield { type: 'park' }
    const upTo = Math.round((words * (part + 1)) / parts)
    let text = ''
    for (; said < upTo; said++) {
      const word = WORDS[said % WORDS.length]!
      text += word
      yield { type: 'text.delta', text: word }
    }
    if (text) yield { type: 'text.completed', text }
    if (used < tools) yield* toolCall(used++, cwd)
  }
}

// A tool call as Claude Code sends one: started, a permission request for those that change something, its output.
function* toolCall(n: number, cwd: string): Generator<Step> {
  const toolId = `load-${++calls}`
  const output = OUTPUTS[n % OUTPUTS.length]!
  const file = join(cwd, 'src', `file${n % 20}.ts`)
  if (n % 2 === 0) {
    const command = `cd ${cwd} && npm test -- src/file${n % 20}.test.ts 2>&1 | tail -40`
    const call = { toolId, name: 'Bash', kind: 'shell', summary: command, input: { command, description: 'Run the tests' } }
    yield { type: 'tool.started', ...call }
    yield { type: 'permission.requested', requestId: `ask-${toolId}`, command, ...call }
  } else if (n % 4 === 1) {
    yield { type: 'tool.started', toolId, name: 'Read', kind: 'read', summary: file, path: file, input: { file_path: file } }
  } else {
    const call = { toolId, name: 'Edit', kind: 'edit', summary: file, path: file, input: { file_path: file, old_string: LINE.repeat(4), new_string: LINE.repeat(5) } }
    yield { type: 'tool.started', ...call }
    yield { type: 'permission.requested', requestId: `ask-${toolId}`, ...call }
  }
  yield { type: 'tool.completed', toolId, output, isError: false }
}

export type SeedChat = { id: string; turns: number }

/** A main folder with these chats, each on the same small git repo. No settings: the core starts it as a new install,
 *  so every default a new user gets (Memory on, git folders edited in place) is measured. root is new and empty; the user's home, the
 *  main folder and the repo sit side by side in it, since the core won't let agents work inside the first two. */
export function seedServer(root: string, chats: SeedChat[]) {
  const garage = join(root, 'main')
  const repo = join(root, 'project')
  mkdirSync(join(root, 'home'), { recursive: true })
  mkdirSync(join(repo, 'src'), { recursive: true })
  mkdirSync(join(garage, 'chats'), { recursive: true })
  for (let i = 0; i < 20; i++) writeFileSync(join(repo, 'src', `file${i}.ts`), LINE.repeat(100))
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=perf', '-c', 'user.email=perf@localhost', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'Start')
  chats.forEach((chat, order) => {
    const dir = join(garage, 'chats', chat.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id: chat.id, name: chat.id, folders: [repo], files: [], engine: 'fake', archived: false, createdAt: SEEDED_AT, order }) + '\n')
    writeFileSync(join(dir, 'log.jsonl'), turns(chat.turns, 1).map((entry) => JSON.stringify(entry) + '\n').join(''))
  })
  return garage
}
