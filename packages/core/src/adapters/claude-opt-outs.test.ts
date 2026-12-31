// The user's own choice to send Anthropic no usage or error reports, kept on every claude Kothar starts.
import { describe, expect, it, vi } from 'vitest'
import type { Machine } from '../shared.ts'
import { createClaudeCode } from './claude-code.ts'
import { CLAUDE_OPT_OUTS } from './claude-opt-outs.ts'
import { fakeMachine } from './test-machine.ts'

const SETTINGS = '/Users/me/.claude/settings.json'
const ACCOUNT = '/garage/accounts/claude-code/work'
const settings = (env: unknown) => JSON.stringify({ model: 'opus', env })
const file = (stdout: string, code = 0) => ({ code, stdout, stderr: '' })
const RESULT = file(JSON.stringify({ type: 'result', is_error: false, result: 'ok' }))

/** Claude Code for a user whose settings.json reads as `saved`, on a machine that keeps what it started. */
function start(saved: ReturnType<typeof file>, env: Record<string, string> = {}, path = SETTINGS) {
  const answers = { [`/bin/cat ${path}`]: saved, 'claude --version': file('2.1.358\n'), 'claude auth status': file('{"loggedIn":true}'), claude: RESULT }
  const fake = fakeMachine(answers)
  const adapter = createClaudeCode({ env, home: '/Users/me' })
  const detect = async () => {
    const before = fake.spawned.length
    const status = adapter.detect(fake.machine)
    await vi.waitFor(() => expect(fake.spawned).toHaveLength(before + 1))
    fake.exit(0)
    return status
  }
  const turn = (accountDir?: string) => {
    adapter.start(fake.machine, { cwd: '/work', instructions: '', ...(accountDir && { accountDir }) }, () => {})
    return fake.spawned.at(-1)!.env!
  }
  const reads = () => fake.ran.filter((run) => run.command === '/bin/cat').length
  return { fake, answers, adapter, detect, turn, reads }
}

/** Those of the four that a start's environment has. */
const passed = (env: Record<string, string> = {}) => Object.fromEntries(Object.entries(env).filter(([name]) => (CLAUDE_OPT_OUTS as readonly string[]).includes(name)))

describe("an opt-out in the user's Claude settings", () => {
  const optedOut = { DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' }

  it.each([undefined, ACCOUNT])('reaches every claude Kothar starts (account folder: %s)', async (accountDir) => {
    const { fake, adapter, detect, turn } = start(file(settings(optedOut)))
    await detect()
    const call = { cwd: '/work', ...(accountDir && { accountDir }) }
    await adapter.accounts!.status(fake.machine, accountDir)
    await adapter.complete!(fake.machine, { ...call, system: 's', prompt: 'p', model: 'm', timeoutMs: 1 })
    await adapter.usage!(fake.machine, call)
    adapter.accounts!.login!(fake.machine, accountDir, () => {})
    if (accountDir) await adapter.accounts!.logout(fake.machine, accountDir)
    turn(accountDir)
    const starts = [...fake.ran, ...fake.spawned].filter(({ command }) => command === 'claude')
    // Version, two sign-in checks, a summary, /usage, the model list, a sign-in, a turn, and a sign-out of an account.
    expect(starts).toHaveLength(accountDir ? 9 : 8)
    for (const { args, env } of starts) expect(env, args.join(' ')).toMatchObject(optedOut)
    expect(fake.spawned.at(-1)!.env!.CLAUDE_CONFIG_DIR).toBe(accountDir)
  })

  it('counts for a call made before anything was detected', async () => {
    const { fake, adapter } = start(file(settings(optedOut)))
    await adapter.complete!(fake.machine, { cwd: '/work', system: 's', prompt: 'p', model: 'm', timeoutMs: 1 })
    expect(passed(fake.ran.at(-1)!.env)).toEqual(optedOut)
  })

  it('is passed as written, "0" too, and nothing else from the file is', async () => {
    const env = { DISABLE_TELEMETRY: '0', DO_NOT_TRACK: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: 1, DISABLE_ERROR_REPORTING: '', ANTHROPIC_API_KEY: 'sk-secret', PATH: '/evil' }
    const { fake, detect, turn } = start(file(settings(env)))
    await detect()
    const sent = turn()
    expect(passed(sent)).toEqual({ DISABLE_TELEMETRY: '0', DO_NOT_TRACK: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
    expect(sent).not.toHaveProperty('PATH')
    expect(JSON.stringify([fake.ran, fake.spawned])).not.toContain('sk-secret')
  })

  it("is read from the user's own CLAUDE_CONFIG_DIR when they have one", async () => {
    const { detect, turn } = start(file(settings(optedOut)), { CLAUDE_CONFIG_DIR: '/cfg' }, '/cfg/settings.json')
    await detect()
    expect(passed(turn(ACCOUNT))).toEqual(optedOut)
  })

  it('is read when the engine is detected, not at each start, and a change counts from then', async () => {
    const { answers, fake, adapter, detect, turn, reads } = start(file(settings(optedOut)))
    await Promise.all([adapter.accounts!.status(fake.machine), detect()])
    turn()
    turn()
    await adapter.accounts!.status(fake.machine)
    expect(reads()).toBe(1)
    answers[`/bin/cat ${SETTINGS}`] = file(settings({ DO_NOT_TRACK: '1' }))
    await detect()
    expect(passed(turn())).toEqual({ DO_NOT_TRACK: '1' })
  })

  it('stands while the file is half saved or gives no answer, and ends when it is gone', async () => {
    const { answers, detect, turn } = start(file(settings(optedOut)))
    await detect()
    for (const saved of [file('{"env": {'), { code: null, stdout: '', stderr: 'timed out' }]) {
      answers[`/bin/cat ${SETTINGS}`] = saved as ReturnType<typeof file>
      await detect()
      expect(passed(turn())).toEqual(optedOut)
    }
    answers[`/bin/cat ${SETTINGS}`] = file('', 1)
    await detect()
    expect(passed(turn())).toEqual({})
  })
})

describe('a user who chose nothing', () => {
  it.each([
    ['no file', file('', 1)],
    ['a broken file', file('{"env": {')],
    ['a file that is not settings', file('[1]')],
    ['no env', file('{"model":"opus"}')],
    ['an env that is not one', file(settings('DISABLE_TELEMETRY'))],
    ['other variables only', file(settings({ FOO: '1' }))],
  ])('gets the default, with %s', async (_what, saved) => {
    const { detect, turn } = start(saved)
    expect(await detect()).toMatchObject({ installed: true, signedIn: true })
    expect(passed(turn())).toEqual({})
  })

  it('still gets a turn and an answer when the file cannot be read at all', async () => {
    const { fake, adapter } = start(file(''))
    const machine: Machine = { ...fake.machine, run: (command, ...rest) => (command === '/bin/cat' ? Promise.reject(new Error('no cat')) : fake.machine.run(command, ...rest)) }
    expect(await adapter.accounts!.status(machine)).toEqual({ signedIn: true })
    adapter.start(machine, { cwd: '/work', instructions: '' }, () => {})
    expect(passed(fake.spawned.at(-1)!.env)).toEqual({})
  })
})
