// Claude Code reports usage and errors to Anthropic unless its user opts out, in their environment or under `env` in
// their Claude settings.json. Kothar starts it without that file (--setting-sources ''), so the adapter passes these
// four on, as they're written: "0" opts out too in some of them (code.claude.com/docs/en/env-vars). Nothing else in the
// file is used, and someone who chose nothing gets Claude Code's own default.
import type { Machine } from '../shared.ts'
import { isRecord } from '../util.ts'
import { jsonOf } from './setup.ts'

export const CLAUDE_OPT_OUTS = ['DISABLE_TELEMETRY', 'DO_NOT_TRACK', 'DISABLE_ERROR_REPORTING', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] as const

const READ_TIMEOUT_MS = 5_000

/** The opt-outs set in a settings.json's text; undefined when it isn't JSON. */
function optOutsIn(text: string): Record<string, string> | undefined {
  const settings = jsonOf(text)
  if (settings === undefined) return undefined
  const env = isRecord(settings) && isRecord(settings.env) ? settings.env : {}
  return Object.fromEntries(
    CLAUDE_OPT_OUTS.flatMap((name) => {
      const value = env[name]
      const set = (typeof value === 'string' && value !== '') || typeof value === 'number' || typeof value === 'boolean'
      return set ? [[name, String(value)]] : []
    }),
  )
}

/** The user's opt-outs in this settings.json, read through the machine and kept. A read never fails. */
export function openClaudeOptOuts(file: string) {
  type Kept = { env: Record<string, string>; read?: Promise<Record<string, string>>; reading: boolean }
  const machines = new WeakMap<Machine, Kept>()
  const keptFor = (machine: Machine) => {
    const kept = machines.get(machine) ?? { env: {}, reading: false }
    machines.set(machine, kept)
    return kept
  }
  /** Reads the file again; asked while it's being read, that read's answer. */
  const read = (machine: Machine) => {
    const kept = keptFor(machine)
    if (kept.read && kept.reading) return kept.read
    kept.reading = true
    kept.read = (async () => {
      const result = await machine.run('/bin/cat', [file], { cwd: '/', timeoutMs: READ_TIMEOUT_MS }).catch(() => undefined)
      // No answer in time, or a file caught half saved, says nothing new: what was known stands. No file is no choice.
      if (result && result.code !== null) kept.env = result.code === 0 ? (optOutsIn(result.stdout) ?? kept.env) : {}
      kept.reading = false
      return kept.env
    })()
    return kept.read
  }
  return {
    read,
    /** As last read, reading it only if it never was. */
    get: (machine: Machine) => keptFor(machine).read ?? read(machine),
    /** As last read, for a start that can't wait: the core reads accounts and engines before any turn. */
    known: (machine: Machine) => keptFor(machine).env,
  }
}
