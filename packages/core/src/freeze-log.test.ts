import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'
import { until } from './test-wait.ts'
import { doing, doingEvent, FREEZE_LOG_TEMP, safeName } from './freeze-log.ts'

const CHILD = join(import.meta.dirname, 'freeze-log.child.ts')
const SECRET = 'sk-live-4f9Qz8TOPSECRETtoken'
// The runtime the child runs on: Node, or (KOTHAR_FREEZE_RUNTIME, with ELECTRON_RUN_AS_NODE=1) Electron's own, to try
// the worker and the stack capture on the Node and V8 the app ships with.
const RUNTIME = process.env.KOTHAR_FREEZE_RUNTIME || process.execPath

type Child = { proc: ChildProcess; file: string; next: (line: string) => Promise<void>; send: (line: string) => void }
const children: ChildProcess[] = []
const dirs: string[] = []

afterEach(() => {
  for (const proc of children.splice(0)) if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// Starts freeze-log.child.ts on a log file of its own and waits until its watch is running.
async function start({ thresholdMs = 300, maxBytes = 256 * 1024, version = '9.9.9-test' } = {}): Promise<Child> {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-freeze-'))
  dirs.push(dir)
  const file = join(dir, 'freezes.log')
  const proc = spawn(RUNTIME, [CHILD, file, String(thresholdMs), String(maxBytes), version], { stdio: ['pipe', 'pipe', 'inherit'] })
  children.push(proc)
  const seen: string[] = []
  const waiting: { line: string; resolve: () => void }[] = []
  createInterface({ input: proc.stdout! }).on('line', (line) => {
    const at = waiting.findIndex((w) => w.line === line)
    if (at >= 0) waiting.splice(at, 1)[0]!.resolve()
    else seen.push(line)
  })
  const next = (line: string) => {
    const at = seen.indexOf(line)
    if (at < 0) return new Promise<void>((resolve) => waiting.push({ line, resolve }))
    seen.splice(at, 1)
    return Promise.resolve()
  }
  const send = (line: string) => void proc.stdin!.write(`${line}\n`)
  await next('ready')
  return { proc, file, next, send }
}

const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : '')
const exited = (proc: ChildProcess) => new Promise<void>((resolve) => (proc.exitCode !== null || proc.signalCode !== null ? resolve() : proc.once('exit', () => resolve())))

describe('freeze log', { timeout: 30_000 }, () => {
  it('writes the entry while the main thread is still blocked, and it stays once the process is killed', async () => {
    const child = await start()
    child.send(`command curl -H "Authorization: Bearer ${SECRET}" https://example.com`)
    await child.next('blocking')
    await until(() => read(child.file).includes('freeze:'), { what: 'the freeze entry' })
    // Still blocked: the process is alive and has printed nothing since.
    expect(child.proc.exitCode).toBe(null)
    const entry = read(child.file)
    expect(entry).toMatch(/freeze: Kothar has not answered for [\d.]+ s \(and counting\)/)
    expect(entry).toMatch(/doing: checking a command \(chat chat-7f3a, tool Bash, \d+ characters\), started \d{4}-\d\d-\d\d /)
    expect(entry).toMatch(/Kothar 9\.9\.9-test, up [\d.]+ s, memory \d+ MB, last heartbeat /)
    expect((statSync(child.file).mode & 0o777).toString(8)).toBe('600')

    // The force-quit the user does.
    child.proc.kill('SIGKILL')
    await exited(child.proc)
    expect(read(child.file)).toContain(entry.trim())
  })

  it('names the stuck function, from a stack taken while it runs', async () => {
    const child = await start()
    child.send('command ls')
    await child.next('blocking')
    await until(() => /stack/.test(read(child.file)), { what: 'the stack' })
    const log = read(child.file)
    expect(log).toMatch(/at checkTheCommand \(freeze-log\.child\.ts:\d+\)/)
  })

  it('adds the length when the thread comes back', async () => {
    const child = await start()
    const release = join(child.file + '.release')
    child.send(`block ${release}`)
    await child.next('blocking')
    await until(() => read(child.file).includes('freeze:'), { what: 'the freeze entry' })
    expect(read(child.file)).toMatch(/doing: saving a chat \(chat chat-b10c\)/)
    // The stack is taken with a brief debugger pause; the thread goes on after it.
    await until(() => read(child.file).includes('stack ('), { what: 'the stack' })
    writeFileSync(release, '')
    await child.next('unblocked')
    await until(() => read(child.file).includes('recovered:'), { what: 'the recovery line' })
    expect(read(child.file)).toMatch(/recovered: Kothar answers again, after about [\d.]+ s/)
  })

  it('writes nothing while nothing freezes', async () => {
    // Long enough for the watch to look past its threshold many times over.
    const child = await start({ thresholdMs: 200 })
    child.send('ticks 20')
    await child.next('ticked')
    expect(existsSync(child.file)).toBe(false)
  })

  it('costs next to no CPU while nothing freezes', async () => {
    const child = await start()
    const said = new Promise<string>((resolve) => {
      createInterface({ input: child.proc.stdout! }).on('line', (line) => line.startsWith('cpu ') && resolve(line))
    })
    // 40 looks 50 ms apart, 20 times as often as the app's: the worker and the heartbeat together.
    child.send('cpu 40')
    const [, cpuMs, wallMs] = (await said).split(' ').map(Number)
    expect(cpuMs! / wallMs!).toBeLessThan(0.05)
  })

  it("doesn't take the computer sleeping for a freeze", async () => {
    const child = await start({ thresholdMs: 200 })
    // A sleeping Mac holds every thread at once, as SIGSTOP does.
    child.proc.kill('SIGSTOP')
    const stoppedAt = performance.now()
    // real-time: the process must stay stopped well past the threshold, as a sleeping Mac would
    await until(() => performance.now() - stoppedAt > 1000, { what: 'a second stopped', everyMs: 50 })
    child.proc.kill('SIGCONT')
    child.send('ticks 10')
    await child.next('ticked')
    expect(existsSync(child.file)).toBe(false)
  })

  it('keeps the file under its cap, dropping the oldest entries', async () => {
    const child = await start({ maxBytes: 2000 })
    child.send('windows 60')
    await until(() => read(child.file).includes('page ended (last'), { what: 'the last entry' })
    const log = read(child.file)
    expect(Buffer.byteLength(log)).toBeLessThanOrEqual(2000)
    expect(log.startsWith('# Kothar freeze log.')).toBe(true)
    expect(log).toContain('window: the window stopped responding')
    expect(log.split('\n').filter((line) => line.includes('stopped responding')).length).toBeLessThan(60)
  })

  it('trims through one fixed file, the one kept from agents, and leaves none behind', async () => {
    const child = await start({ maxBytes: 2000 })
    // Left by a trim that was cut off: the next one writes over it and renames it, so it's gone only if the name matches.
    const temp = join(dirname(child.file), FREEZE_LOG_TEMP)
    writeFileSync(temp, 'cut off')
    child.send('windows 60')
    await until(() => read(child.file).includes('page ended (last'), { what: 'the last entry' })
    expect(readdirSync(dirname(child.file))).toEqual(['freezes.log'])
    expect(read(child.file)).not.toContain('cut off')
  })

  it('counts the cap in bytes, not characters', async () => {
    // Each entry is some 400 more bytes than characters. A cap just under what these entries take is passed by bytes but
    // not by characters.
    const size = async (maxBytes?: number) => {
      const child = await start({ maxBytes, version: '版'.repeat(200) })
      child.send('windows 4')
      await until(() => read(child.file).includes('page ended (last'), { what: 'the last entry' })
      return statSync(child.file).size
    }
    const cap = (await size()) - 100
    expect(await size(cap)).toBeLessThanOrEqual(cap)
  })

  it('never writes a secret from a command, its summary or its input', async () => {
    const child = await start()
    child.send(`command export TOKEN=${SECRET} && deploy --key ${SECRET}`)
    await child.next('blocking')
    await until(() => /stack/.test(read(child.file)), { what: 'the whole entry' })
    const log = read(child.file)
    const command = `export TOKEN=${SECRET} && deploy --key ${SECRET}`
    expect(log).toContain(`tool Bash, ${command.length} characters`)
    expect(log).not.toContain(SECRET)
    expect(log).not.toContain('TOPSECRET')
    expect(log).not.toContain('deploy')
  })
})

describe('marking steps', () => {
  it('costs one check and nothing else when no watch runs', () => {
    const done = doing('saving a chat', 'x')
    expect(done).toBe(doingEvent('checking a command', 'x', { type: 'text.delta' }))
    done()
  })

  it('keeps only names: no spaces, quotes or anything past 80 characters', () => {
    expect(safeName('Bash" ; echo $HOME')).toBe('BashechoHOME')
    expect(safeName('mcp__kothar__zoom')).toBe('mcp__kothar__zoom')
    expect(safeName('x'.repeat(200))).toHaveLength(80)
  })
})
