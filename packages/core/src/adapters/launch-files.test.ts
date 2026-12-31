import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localMachine } from '../machine.ts'
import type { Adapter, EngineEvent, Machine } from '../shared.ts'
import { createClaudeCode } from './claude-code.ts'
import { createCodex } from './codex.ts'
import { LAUNCH_TEXT_BYTES, openLaunchFiles } from './launch-files.ts'
import { createOpencode } from './opencode.ts'
import { createPi } from './pi.ts'
import { fakeMachine } from './test-machine.ts'
import type { UserEnv } from './user-env.ts'

// Linux's limit for one argument or variable, its closing zero included.
const LINUX_LIMIT = 128 * 1024
// Fewer characters than the limit, more bytes; the ends show that nothing trims or adds to it.
const LONG = `\n 开始 "$HOME" \`x\` %s \\n\n${'请把登录页面的按钮改成蓝色'.repeat(4000)}\n结束 \n\n`

// Everything the tests' engines and launch files write, temp folders included.
let root: string
const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR }
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-long-')))
  for (const dir of ['bin', 'tmp', 'home', 'key', 'work']) mkdirSync(join(root, dir))
  writeFileSync(join(root, 'key', 'token'), 'token-1')
  process.env.TMPDIR = join(root, 'tmp')
})
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  rmSync(root, { recursive: true, force: true })
})

const user = (): UserEnv => ({ env: {}, home: join(root, 'home'), platform: process.platform })
const temps = () => readdirSync(join(root, 'tmp'))
const own = () => ({ url: 'http://127.0.0.1:1/mcp', token: 'token-1', dir: join(root, 'key') })

// Each engine that takes text at its launch: its command, and the shell line that saves the instructions it got to
// $OUT, from the option or file it reads them from.
const optionAfter = (names: string) =>
  `while [ $# -gt 0 ]; do case "$1" in ${names}) if [ -f "$2" ]; then cat "$2"; else printf %s "$2"; fi > "$OUT";; esac; shift; done`
const ENGINES: [name: string, create: (user: UserEnv) => Adapter, command: string, save: string][] = [
  ['Claude Code', createClaudeCode, 'claude', optionAfter('--append-system-prompt|--append-system-prompt-file|--system-prompt|--system-prompt-file')],
  ['pi', createPi, 'pi', optionAfter('--append-system-prompt|--system-prompt')],
  ['OpenCode', createOpencode, 'opencode', 'if [ "$1" = run ]; then cp "$XDG_CONFIG_HOME/opencode/opencode.json" "$OUT"; else cat "$XDG_CONFIG_HOME/opencode/AGENTS.md" > "$OUT"; fi'],
]

/** Puts a stand-in for command on the PATH that runs script, with $OUT set. */
function install(command: string, script: string) {
  const out = join(root, 'out')
  writeFileSync(join(root, 'bin', command), `#!/bin/sh\nOUT='${out}'\n${script}\n`)
  chmodSync(join(root, 'bin', command), 0o755)
  process.env.PATH = `${join(root, 'bin')}:${saved.PATH}`
  return out
}

const longest = ({ args, env }: { args: string[]; env?: Record<string, string> }) =>
  Math.max(...[...args, ...Object.entries(env ?? {}).map(([name, value]) => `${name}=${value}`)].map((text) => Buffer.byteLength(text) + 1))

it('the long text is over the limit in bytes, not in characters', () => {
  expect(LONG.length).toBeLessThan(LAUNCH_TEXT_BYTES)
  expect(Buffer.byteLength(LONG)).toBeGreaterThan(LINUX_LIMIT)
})

it.runIf(process.platform === 'linux')('Linux refuses to start a process with an argument over the limit', () => {
  expect(spawnSync('/bin/true', [LONG]).error).toMatchObject({ code: 'E2BIG' })
})

describe.each(ENGINES)('%s with instructions over 128 KB', (_name, create, command, save) => {
  for (const [where, kotharMcp] of [["in the session's own folder", own], ['with no folder of its own', () => undefined]] as const) {
    it(`starts and gets every byte of them, ${where}`, async () => {
      const out = install(command, save)
      const mcp = kotharMcp()
      const ended = await new Promise<EngineEvent>((resolve, reject) => {
        try {
          create(user()).start(localMachine, { cwd: join(root, 'work'), instructions: LONG, ...(mcp && { kotharMcp: mcp }) }, (e) => e.type === 'session.ended' && resolve(e))
        } catch (error) {
          reject(error)
        }
      })
      expect(ended).toEqual({ type: 'session.ended' })
      expect(readFileSync(out, 'utf8')).toBe(LONG)
      expect(temps()).toEqual([])
    })
  }

  it("keeps them in the session's own folder, for this user only, and off the command line and environment", () => {
    const fake = fakeMachine()
    create(user()).start(fake.machine, { cwd: '/work', instructions: LONG, kotharMcp: own() }, () => {})
    expect(longest(fake.spawned[0]!)).toBeLessThan(LINUX_LIMIT)
    const holding = readdirSync(join(root, 'key')).map((name) => join(root, 'key', name)).filter((file) => readFileSync(file, 'utf8') === LONG)
    expect(holding).toHaveLength(1)
    expect(statSync(holding[0]!).mode & 0o777).toBe(0o600)
    expect(temps()).toEqual([])
  })

  it('passes extension servers over the limit in a file too', () => {
    for (const kotharMcp of [own(), undefined]) {
      const fake = fakeMachine()
      const mcpServers = [{ name: 'big', command: 'big', env: { TEXT: LONG } }]
      create(user()).start(fake.machine, { cwd: '/work', instructions: LONG, mcpServers, ...(kotharMcp && { kotharMcp }) }, () => {})
      expect(longest(fake.spawned[0]!)).toBeLessThan(LINUX_LIMIT)
      fake.exit(0)
    }
    expect(temps()).toEqual([])
  })

  it('removes a temp folder after Stop, once the engine is gone', () => {
    const fake = fakeMachine()
    const session = create(user()).start(fake.machine, { cwd: '/work', instructions: LONG }, () => {})
    const [temp] = temps()
    expect(statSync(join(root, 'tmp', temp!)).mode & 0o777).toBe(0o700)
    session.close()
    expect(fake.state.killed).toBe(true)
    fake.exit(null)
    expect(temps()).toEqual([])
  })

  it('removes a temp folder when the engine fails to start', () => {
    const machine: Machine = {
      ...fakeMachine().machine,
      spawn() {
        throw new Error('no such engine')
      },
    }
    expect(() => create(user()).start(machine, { cwd: '/work', instructions: LONG }, () => {})).toThrow('no such engine')
    expect(temps()).toEqual([])
  })

  it('makes a one-shot call with a system prompt over the limit, and leaves nothing behind', async () => {
    const out = install(command, save)
    const call = { cwd: join(root, 'work'), system: LONG, prompt: LONG, model: 'm', timeoutMs: 60_000 }
    // The stand-in gives no reply, which some engines count as a failed call; what it was given is what matters.
    await create(user()).complete!(localMachine, call).catch(() => {})
    const got = readFileSync(out, 'utf8')
    expect(command === 'opencode' ? JSON.parse(got).agent['kothar-complete'].prompt : got).toBe(LONG)
    expect(temps()).toEqual([])
  })
})

it('Codex starts with a config and a schema over the limit, and gets every byte', async () => {
  const out = install('codex', 'cat "$CODEX_HOME/config.toml" "$CODEX_HOME/schema.json" > "$OUT"')
  const schema = { type: 'object', description: LONG }
  await createCodex(user()).complete!(localMachine, { cwd: join(root, 'work'), system: LONG, prompt: 'p', schema, model: 'm', timeoutMs: 60_000 }).catch(() => {})
  const got = readFileSync(out, 'utf8')
  expect(got.startsWith(`developer_instructions = ${JSON.stringify(LONG)}\n`)).toBe(true)
  expect(got.endsWith(JSON.stringify(schema))).toBe(true)
  expect(temps()).toEqual([])
})

it('Claude Code asks for a schema too long to pass in the prompt', async () => {
  const fake = fakeMachine({ claude: { code: 0, stdout: '{"result":"{}"}', stderr: '' } })
  const call = { cwd: '/work', system: 'Sum up.', prompt: 'p', schema: { description: LONG }, model: 'm', timeoutMs: 1000 }
  expect(await createClaudeCode(user()).complete!(fake.machine, call)).toBe('{}')
  const run = fake.ran.find((r) => r.command === 'claude')!
  expect(longest(run)).toBeLessThan(LINUX_LIMIT)
  expect(run.args).toContain('--system-prompt-file')
  expect(run.args).not.toContain('--json-schema')
})

describe('launch files', () => {
  it('passes text up to the limit as it is, with no file', () => {
    const files = openLaunchFiles()
    const text = 'a'.repeat(LAUNCH_TEXT_BYTES)
    expect(files.option('--text', '--text-file', 'text.txt', text)).toEqual(['--text', text])
    expect(files.env('TEXT', text)).toEqual({ TEXT: text })
    expect(temps()).toEqual([])
  })

  it("clears what a crashed Kothar left, and not a running one's", () => {
    // A process that has ended, so its pid is nobody's.
    const gone = spawnSync('/bin/sh', ['-c', 'exit 0']).pid
    const left = join(root, 'tmp', `kothar-launch-${gone}-abc`)
    const running = join(root, 'tmp', `kothar-launch-${process.ppid}-abc`)
    for (const dir of [left, running]) mkdirSync(dir)
    const file = openLaunchFiles().write('text.txt', LONG)
    expect(existsSync(left)).toBe(false)
    expect(existsSync(running)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(LONG)
    expect(dirname(dirname(file))).toBe(join(root, 'tmp'))
  })
})
