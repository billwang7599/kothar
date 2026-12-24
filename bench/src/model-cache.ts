// The model calls the replay needs (Kothar's summaries, Claude Code's compaction summary), recorded once and replayed
// by the hash of what was asked. Replaying never calls a model: a call that isn't in the cache is an error. Recording
// (--record) makes the missing calls with Claude Code on the user's own login, started clean as Kothar starts it.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

export type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number }
export type CachedCall = { model: string; reply: string; usage: Usage }
// run: a repeat of the same request (0, the first, keys as it always has); answer: a hard-recall answer call, the only
// kind RECORD_ANSWERS_ONLY lets a recording make.
export type CallRequest = { model: string; system: string; prompt: string; run?: number; answer?: boolean }

export const keyOf = ({ model, system, prompt, run }: CallRequest) =>
  createHash('sha256').update(JSON.stringify(run ? [model, system, prompt, run] : [model, system, prompt])).digest('hex')

// Claude Code's flags for a one-shot call, as Kothar's adapter passes them (claude-code.ts complete): no saved
// session, settings, MCP servers, slash commands or tools.
const CLEAN_ARGS = ['--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--settings', '{"autoMemoryEnabled":false,"attribution":false}']

// Summary calls take seconds; an answer can take minutes.
const SUMMARY_TIMEOUT_MS = Number(process.env.RECORD_CALL_TIMEOUT_MS ?? 120_000)
// RECORD_ANSWER_TIMEOUT_MS: shorter for a flaky connection, so a stalled answer is made again (rerun the replay) sooner.
const ANSWER_TIMEOUT_MS = Number(process.env.RECORD_ANSWER_TIMEOUT_MS ?? 600_000)

function callClaude({ model, system, prompt, answer }: CallRequest): Promise<CachedCall> {
  const args = ['-p', ...CLEAN_ARGS, '--tools', '', '--output-format', 'json', '--model', model, '--system-prompt', system]
  return new Promise((resolve, reject) => {
    const proc = spawn('claude', args, { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    // A call that stalls (Claude Code sometimes hangs for many minutes at start) is killed and made again: a summary
    // call takes seconds, and the compactor retries a failed one at once.
    const timer = setTimeout(() => proc.kill('SIGKILL'), answer ? ANSWER_TIMEOUT_MS : SUMMARY_TIMEOUT_MS)
    proc.stdout.on('data', (d) => (stdout += d))
    proc.stderr.on('data', (d) => (stderr += d))
    proc.on('close', (code) => {
      clearTimeout(timer)
      let reply: any
      try {
        reply = JSON.parse(stdout)
      } catch {}
      if (code !== 0 || !reply || reply.is_error) return reject(new Error(reply?.result || stderr.trim() || `claude exited with ${code}`))
      const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 }
      for (const u of Object.values<any>(reply.modelUsage ?? {})) {
        usage.inputTokens += u.inputTokens ?? 0
        usage.outputTokens += u.outputTokens ?? 0
        usage.cacheReadTokens += u.cacheReadInputTokens ?? 0
        usage.cacheWriteTokens += u.cacheCreationInputTokens ?? 0
        usage.costUsd += u.costUSD ?? 0
      }
      resolve({ model, reply: scrub(String(reply.result ?? '')), usage })
    })
    proc.stdin.end(prompt)
  })
}

export class MissingCall extends Error {}

// A reply can repeat what Claude Code told the model about the user, such as their email address. Recorded replies are
// committed, so addresses are replaced before they're saved (example.* addresses are the bench's own).
const EMAIL = /[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g
export const scrub = (text: string) => text.replace(EMAIL, 'user@example.invalid')

// estimate: answer every missing call with a stand-in (valid summaries JSON for Kothar's items) and count what recording
// would send, without calling a model.
const tokensOfUsage = (u: Usage) => u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.outputTokens
const ledger = process.env.RECORD_LEDGER
const maxTokens = Number(process.env.RECORD_MAX_TOKENS ?? Infinity)
const spent = () => (ledger && existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).reduce((sum, line) => sum + JSON.parse(line).tokens, 0) : 0)

export function openModelCache(path: URL, record: boolean, estimate = false) {
  const calls: Record<string, CachedCall> = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  const used = new Set<string>()
  let made = 0
  const save = () => {
    const sorted = Object.fromEntries(Object.entries(calls).sort(([a], [b]) => a.localeCompare(b)))
    writeFileSync(path, JSON.stringify(sorted, null, 1) + '\n')
  }
  return {
    async call(request: CallRequest): Promise<CachedCall> {
      const key = keyOf(request)
      used.add(key)
      const cached = calls[key]
      if (cached) return cached
      if (estimate) {
        const keys = [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map((m) => m[1])
        const reply = keys.length ? JSON.stringify({ summaries: keys.map((key) => ({ key, text: 'stand-in summary' })) }) : 'stand-in summary'
        const inputTokens = Math.round((request.system.length + request.prompt.length) / 3.5)
        const call = { model: request.model, reply, usage: { inputTokens, outputTokens: keys.length * 60 || 2000, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }
        calls[key] = call
        made++
        return call
      }
      if (record && process.env.RECORD_ANSWERS_ONLY && !request.answer) {
        save()
        throw new MissingCall(`Only answers may be recorded (RECORD_ANSWERS_ONLY), but a ${request.model} call isn't recorded (${key.slice(0, 12)}).`)
      }
      // RECORD_SUMMARIES_ONLY: the other way round, to re-make summaries without asking for (and paying for) answers.
      if (record && process.env.RECORD_SUMMARIES_ONLY && request.answer) {
        save()
        throw new MissingCall(`Only summaries may be recorded (RECORD_SUMMARIES_ONLY), but an answer isn't recorded (${key.slice(0, 12)}).`)
      }
      if (!record) throw new MissingCall(`A model call isn't recorded (${request.model}, ${key.slice(0, 12)}). Run npm run record:summaries.`)
      // A spending cap across runs (RECORD_MAX_TOKENS, counted in RECORD_LEDGER: one line per call made, so a resumed
      // run counts what the earlier ones spent): past it, save and stop.
      if (ledger && spent() >= maxTokens) {
        save()
        console.error(`  stopping: ${spent().toLocaleString('en-US')} tokens recorded, at the cap of ${maxTokens.toLocaleString('en-US')} (RECORD_MAX_TOKENS)`)
        process.exit(4)
      }
      let done: CachedCall
      try {
        done = await callClaude(request)
      } catch (error) {
        // Kothar's compactor retries a failed call at once; a call that keeps failing would loop, so say why.
        const message = String((error as Error).message)
        console.error(`  call failed (${request.model}): ${message.slice(0, 300)}`)
        // A usage limit won't clear on a retry: save what's recorded and stop, rather than loop until it resets.
        if (/hit your .*limit|usage limit|rate.?limit/i.test(message)) {
          save()
          console.error('  stopping: usage limit reached; run again after it resets, recorded calls are kept')
          process.exit(3)
        }
        throw error
      }
      calls[key] = done
      made++
      save()
      if (ledger) appendFileSync(ledger, JSON.stringify({ at: new Date().toISOString(), model: done.model, key, tokens: tokensOfUsage(done.usage), costUsd: done.usage.costUsd }) + '\n')
      process.stderr.write(`  recorded ${request.model}: ${done.usage.inputTokens + done.usage.cacheReadTokens + done.usage.cacheWriteTokens} in, ${done.usage.outputTokens} out\n`)
      return done
    },
    used: () => [...used].map((key) => calls[key]!).filter(Boolean),
    made: () => made,
  }
}
