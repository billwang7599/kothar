// npm run live -- [--turns 0-5] [--repeats 3] [--arms claude-code,kothar] [--out results/live]
//
// The live sanity check, with the real Claude engine on the user's own login. Noisy by nature: the model decides how
// many tool calls a turn takes, and the cache decides what is read or written. It is a check that the replay's shape
// holds, not the result. It never runs in tests or CI.
//   - claude-code: one long `claude -p` stream-json session, started clean (no saved session, settings, plugins, hooks
//     or MCP servers), fed the scripted user messages in order. Permission requests are allowed.
//   - kothar: the real Kothar core (from src/kothar.ts) with its Claude Code adapter, a fresh temporary garage, one
//     space on its own copy of the project; each message is a fresh session seeded with Kothar's memory.
// Each run gets a new copy of the project, and ends with one recall turn asking the facts its turns planted.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { kotharDir, kotharVersion } from './kothar.ts'
import { writeProject } from './project.ts'
import { FACTS, recallMessage, WORK_TURNS } from './scenario.ts'

export const MODEL = 'claude-sonnet-5-5'
export const EFFORT = 'low'
// Claude Code's flags for a clean session, as Kothar's adapter passes them (claude-code.ts start, CLEAN_ARGS), with
// the tools Kothar turns off by default.
const CLEAN_ARGS = ['--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--settings', '{"autoMemoryEnabled":false,"attribution":false}']
// The built-in tools Kothar 0.5.0 turns off by default (Settings → Engines → Tools), as its adapter passed them to
// Claude Code 2.1.319 in a captured session, so both sides offer the model the same built-in tools. (The first live
// check turned off only Agent and Task here, so plain Claude Code had five more tools than Kothar.)
export const KOTHAR_TOOLS_OFF = ['Agent', 'Task', 'Monitor', 'TaskStop', 'EnterPlanMode', 'ExitPlanMode', 'Skill', 'Workflow', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'RemoteTrigger', 'EnterWorktree', 'ExitWorktree', 'SendMessage', 'ListAgents', 'PushNotification', 'PublishPlugin', 'ShareOnboardingGuide', 'DesignSync', 'ReportFindings']
const TURN_TIMEOUT_MS = Number(process.env.TURN_TIMEOUT_MS ?? 5 * 60_000)
const SETTLE_MS = 3000
// The Kothar side's name in the results (KOTHAR_ARM), so runs of two Kothar versions can sit in one report.
const KOTHAR_ARM = process.env.KOTHAR_ARM ?? 'kothar'

export type LiveTurn = {
  arm: string
  run: number
  turn: number
  message: string
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  costUsd: number
  compactions: number
  reply: string
}
export type LiveExtra = { arm: string; run: number; source: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number }

function messagesFor(turns: number[]) {
  const planted = FACTS.filter((f) => turns.includes(f.turn))
  return { messages: [...turns.map((t) => WORK_TURNS[t]!.user), recallMessage(planted)], planted }
}

/** Plain Claude Code: one session for the whole run. */
async function claudeCodeRun(run: number, messages: string[], dir: string): Promise<LiveTurn[]> {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio', ...CLEAN_ARGS, '--disallowedTools', ...KOTHAR_TOOLS_OFF, '--model', MODEL, '--effort', EFFORT]
  const proc = spawn('claude', args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
  const rows: LiveTurn[] = []
  let buffer = ''
  let compactions = 0
  let reply = ''
  let costSoFar = 0
  let resolveTurn: (() => void) | undefined
  let failed: Error | undefined
  const send = (message: unknown) => proc.stdin.write(JSON.stringify(message) + '\n')
  proc.stderr.on('data', () => {})
  proc.on('close', (code) => {
    failed ??= new Error(`claude exited with ${code}`)
    resolveTurn?.()
  })
  proc.stdout.on('data', (chunk) => {
    buffer += chunk
    let at: number
    // Split on \n only: JSON strings may hold U+2028.
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at)
      buffer = buffer.slice(at + 1)
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool') {
        const response = { behavior: 'allow', updatedInput: msg.request.input }
        send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } })
      }
      if (msg.type === 'system' && msg.subtype === 'compact_boundary') compactions++
      if (msg.type === 'assistant') for (const block of msg.message?.content ?? []) if (block.type === 'text') reply = block.text
      if (msg.type === 'result') {
        const u = msg.usage ?? {}
        const cost = Number(msg.total_cost_usd ?? 0)
        rows.push({
          arm: 'claude-code',
          run,
          turn: rows.length,
          message: '',
          inputTokens: u.input_tokens ?? 0,
          cacheReadTokens: u.cache_read_input_tokens ?? 0,
          cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          outputTokens: u.output_tokens ?? 0,
          // total_cost_usd is the session's so far.
          costUsd: cost - costSoFar,
          compactions,
          reply,
        })
        costSoFar = cost
        compactions = 0
        if (msg.is_error) failed = new Error(String(msg.result ?? 'error result'))
        resolveTurn?.()
      }
    }
  })
  try {
    for (const [i, text] of messages.entries()) {
      reply = ''
      const done = new Promise<void>((resolve) => (resolveTurn = resolve))
      send({ type: 'user', message: { role: 'user', content: text } })
      await done
      if (failed) throw failed
      rows[i]!.message = text
      process.stderr.write(`  claude-code run ${run} turn ${i}: ${rowTotal(rows[i]!)} tokens\n`)
    }
  } finally {
    proc.stdin.end()
    if (proc.exitCode === null) proc.kill()
  }
  return rows
}

const rowTotal = (r: LiveTurn) => r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens

/** Kothar: the real core and its Claude Code adapter, in a temporary garage. */
async function kotharRun(run: number, messages: string[], dir: string, scratch: string): Promise<{ rows: LiveTurn[]; extras: LiveExtra[] }> {
  const load = (path: string) => import(pathToFileURL(join(kotharDir, path)).href)
  const [{ startCore }, { claudeCode }] = await Promise.all([load('packages/core/src/main.ts'), load('packages/core/src/adapters/claude-code.ts')])
  const garage = join(scratch, `garage-${run}`)
  const home = join(scratch, `home-${run}`)
  mkdirSync(home, { recursive: true })
  const env = { KOTHAR_GARAGE: garage, KOTHAR_WORK: join(scratch, `work-${run}`), KOTHAR_PORT: '0', KOTHAR_ENGINE: 'claude-code', KOTHAR_TOKEN: 'bench' }
  const app = await startCore({ env, home, adapters: [claudeCode] })
  const core = app.core
  try {
    core.onMessage((message: any) => {
      if (message.type === 'error') process.stderr.write(`  kothar error: ${message.message}\n`)
    })
    core.handle({ type: 'chat.create', name: 'Bench', engine: 'claude-code', folders: [dir] }, () => {})
    const chat = () => core.chats().find((c: any) => c.name === 'Bench')
    const id = chat().id
    core.handle({ type: 'chat.setModel', chatId: id, engine: 'claude-code', model: MODEL, thinking: EFFORT }, () => {})
    // Allow every tool call, as the plain session does: the space's Allow all switch, and any request still open.
    core.handle({ type: 'chat.setPermission', chatId: id, name: 'allowAll', enabled: true }, () => {})
    // Let Kothar finish starting before the first message, as it has by the time a person types one: an extension
    // that comes up a moment late (the browser's relay) would otherwise change the instructions after the first
    // message, and the next session would cache them again.
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    const answered = new Set<string>()
    const allowOpen = () => {
      const entries = chat().entries
      const resolved = new Set(entries.filter((e: any) => e.type === 'permission.resolved').map((e: any) => e.requestId))
      for (const e of entries) {
        if (e.type !== 'permission.requested' || resolved.has(e.requestId) || answered.has(e.requestId)) continue
        answered.add(e.requestId)
        try {
          core.handle({ type: 'permission.respond', chatId: id, requestId: e.requestId, allow: true }, () => {})
        } catch {
          // Already settled (Allow all, or the turn moved on): nothing to answer.
        }
      }
    }
    const idle = () =>
      new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + TURN_TIMEOUT_MS
        const check = () => {
          allowOpen()
          if (chat().status === 'idle' && !chat().queue.length) resolve()
          else if (Date.now() > deadline) {
            const last = chat().entries.slice(-6).map((e: any) => JSON.stringify(e).slice(0, 300))
            reject(new Error(`Kothar turn still ${chat().status} after ${TURN_TIMEOUT_MS / 60000} min. Last entries:\n${last.join('\n')}`))
          }
          else setTimeout(check, 250)
        }
        setTimeout(check, 500)
      })
    const replies: string[] = []
    // When each turn ended, to put each saved usage record in its turn.
    const ends: number[] = []
    for (const [i, text] of messages.entries()) {
      core.handle({ type: 'chat.send', chatId: id, text }, () => {})
      await idle()
      const turnStart = chat().entries.findLastIndex((e: any) => e.type === 'user.message')
      const after = chat().entries.slice(turnStart)
      replies.push(after.filter((e: any) => e.type === 'text.completed').map((e: any) => e.text).join('\n'))
      const ended = after.find((e: any) => (e.type === 'turn.completed' || e.type === 'session.ended') && e.error)
      if (ended) throw new Error(`Kothar turn ${i} ended early: ${ended.error}`)
      ends.push(Date.now())
      process.stderr.write(`  kothar run ${run} turn ${i} done\n`)
    }
    // Every model call of the chat, as Kothar saved them: its turns, and its extensions' one-shot calls.
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const usagePath = join(garage, 'chats', id, 'usage.jsonl')
    const records: any[] = existsSync(usagePath) ? readFileSync(usagePath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
    const turnRecords = records.filter((r) => r.source === 'turn')
    const rows: LiveTurn[] = messages.map((message, turn) => {
      const mine = turnRecords.filter((r) => {
        const at = Date.parse(r.at)
        return at <= ends[turn]! && (turn === 0 || at > ends[turn - 1]!)
      })
      const total = (key: string) => mine.reduce((s, r) => s + (r[key] ?? 0), 0)
      return { arm: KOTHAR_ARM, run, turn, message, inputTokens: total('inputTokens'), cacheReadTokens: total('cacheReadTokens'), cacheWriteTokens: total('cacheWriteTokens'), outputTokens: total('outputTokens'), costUsd: total('costUsd'), compactions: 0, reply: replies[turn] ?? '' }
    })
    const extras: LiveExtra[] = []
    for (const record of records.filter((r) => r.source !== 'turn')) {
      const source = `${record.source}${record.extension ? `:${record.extension}` : ''}`
      let extra = extras.find((x) => x.source === source)
      if (!extra) extras.push((extra = { arm: KOTHAR_ARM, run, source, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }))
      extra.calls++
      extra.inputTokens += (record.inputTokens ?? 0) + (record.cacheReadTokens ?? 0) + (record.cacheWriteTokens ?? 0)
      extra.outputTokens += record.outputTokens ?? 0
      extra.costUsd += record.costUsd ?? 0
    }
    writeFileSync(join(scratch, `kothar-usage-${run}.jsonl`), records.map((r) => JSON.stringify(r)).join('\n') + '\n')
    return { rows, extras }
  } finally {
    await app.close(true)
  }
}

const parseTurns = (spec: string) => {
  const [from, to] = spec.split('-').map(Number)
  return Array.from({ length: (to ?? from!) - from! + 1 }, (_, i) => from! + i)
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      turns: { type: 'string', default: '0-5' },
      repeats: { type: 'string', default: '3' },
      arms: { type: 'string', default: 'claude-code,kothar' },
      out: { type: 'string', default: 'results/live' },
      'max-tokens': { type: 'string', default: '3000000' },
    },
  })
  const turns = parseTurns(values.turns)
  const { messages, planted } = messagesFor(turns)
  const arms = values.arms.split(',')
  const maxTokens = Number(values['max-tokens'])
  mkdirSync(values.out, { recursive: true })
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-bench-live-')))
  const rows: LiveTurn[] = []
  const extras: LiveExtra[] = []
  const spent = () => rows.reduce((s, r) => s + rowTotal(r), 0) + extras.reduce((s, x) => s + x.inputTokens + x.outputTokens, 0)
  const save = () => {
    writeFileSync(join(values.out, 'turns.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    writeFileSync(join(values.out, 'extras.jsonl'), extras.map((r) => JSON.stringify(r)).join('\n') + (extras.length ? '\n' : ''))
    writeFileSync(join(values.out, 'meta.json'), JSON.stringify({ model: MODEL, effort: EFFORT, turns, planted: planted.map((f) => f.id), kothar: kotharVersion() }, null, 2) + '\n')
  }
  try {
    for (let run = 0; run < Number(values.repeats); run++) {
      // Alternate which side goes first, so neither always meets a warmer cache.
      for (const arm of run % 2 ? [...arms].reverse() : arms) {
        if (spent() > maxTokens) throw new Error(`Stopped: ${spent()} tokens spent, past --max-tokens ${maxTokens}`)
        const dir = join(scratch, `${arm}-${run}`)
        writeProject(dir)
        if (arm === 'claude-code') rows.push(...(await claudeCodeRun(run, messages, dir)))
        else {
          const result = await kotharRun(run, messages, dir, scratch)
          rows.push(...result.rows)
          extras.push(...result.extras)
        }
        save()
        process.stderr.write(`after ${arm} run ${run}: ${spent()} tokens spent in all\n`)
      }
    }
  } finally {
    if (process.env.KEEP_SCRATCH) process.stderr.write(`kept ${scratch}\n`)
    else rmSync(scratch, { recursive: true, force: true })
  }
  console.log(`${rows.length} turns recorded, ${spent()} tokens in all, in ${values.out}`)
}
