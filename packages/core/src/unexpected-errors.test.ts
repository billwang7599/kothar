// An error nothing catches ends the core cleanly: each test runs a real process (unexpected-errors.child.ts), as the error
// would end the test run itself.
import { type ChildProcess, fork } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'
import { errorForLog } from './unexpected-errors.ts'

const TOKEN = 'window-token-0123456789'
const UI = 'http://localhost:4318'
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).reverse().forEach((cleanup) => cleanup()))

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

type Told = { ready?: true; engine?: number; printed?: true; stopping?: number; listening?: true; threw?: number }

async function start(args: string[], env: Record<string, string> = {}) {
  const proc: ChildProcess = fork(join(import.meta.dirname, 'unexpected-errors.child.ts'), args, {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  cleanups.push(() => proc.kill('SIGKILL'))
  const told: Told[] = []
  let out = ''
  let errors = ''
  proc.stdout!.on('data', (chunk) => (out += chunk))
  proc.stderr!.on('data', (chunk) => (errors += chunk))
  proc.on('message', (message: Told) => told.push(message))
  const exited = new Promise<number | string | null>((resolve) => proc.once('close', (code, signal) => resolve(code ?? signal)))
  const hears = (what: keyof Told) => until(() => told.some((message) => what in message), { what })
  await Promise.race([hears('ready'), exited.then((code) => Promise.reject(new Error(`It ended (${code}): ${errors}`)))])
  return { proc, told, hears, exited, out: () => out, errors: () => errors }
}

async function core(prepare: (garage: string) => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-unexpected-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  // A space in it, as in Application Support.
  const garage = join(dir, 'main folder')
  mkdirSync(garage)
  prepare(garage)
  const marker = join(garage, 'engine-ended-by-itself')
  const child = await start(['core', marker], { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0', KOTHAR_TOKEN: TOKEN })
  const engine = child.told.find((message) => message.engine)!.engine!
  cleanups.push(() => void (alive(engine) && process.kill(engine, 'SIGKILL')))
  const port = Number(/127\.0\.0\.1:(\d+)/.exec(child.out())![1])
  return { ...child, garage, marker, engine, port }
}

/** A window on this core, and what it's told. */
async function openWindow(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${TOKEN}`, { origin: UI })
  cleanups.push(() => socket.terminate())
  socket.on('error', () => {})
  const messages: CoreMessage[] = []
  socket.on('message', (data) => messages.push(JSON.parse(String(data))))
  await until(() => messages.some((message) => message.type === 'snapshot'))
  return { socket, messages, errors: () => messages.flatMap((message) => (message.type === 'error' ? [message.message] : [])) }
}

// A community extension that goes wrong when the test says how, over the process's IPC ({ extension: how }).
const FAULTY = `import { connect } from 'node:net'
let host
let threw = 0
const ways = {
  timer: () => setTimeout(() => { throw Object.assign(new Error('timer broke with --api-key sk-abcdefgh12345678'), { token: 'field-secret' }) }),
  listener: () => { throw new Error('listener broke') },
  refused: () => setTimeout(() => host['ru' + 'n']('ls', [])),
  text: () => setTimeout(() => { throw 'only text' }),
  socket: () => connect(1, '127.0.0.1'),
  often: () => setInterval(() => { if (++threw === 200) process.send({ threw }); throw new Error('again ' + threw) }, 1),
}
process.on('message', (message) => ways[message.extension]?.())
export default { id: 'faulty', name: 'Faulty', description: 'Goes wrong.', enabledByDefault: true, onStart(context) { host = context.host; process.send({ listening: true }) } }
`

function installFaulty(garage: string) {
  const dir = join(garage, 'community', 'faulty')
  mkdirSync(dir, { recursive: true })
  const manifest = { id: 'faulty', name: 'Faulty', version: '1.0.0', author: 'Someone', description: 'Goes wrong.', api: 1, uses: ['events', 'network'] }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'main.mjs'), FAULTY)
  writeFileSync(join(dir, 'installed.json'), JSON.stringify({ source: 'marketplace', repo: 'someone/faulty', tag: 'v1', version: '1.0.0', installedAt: '', sha256: {} }))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { faulty: { enabled: true } } }))
}

describe('an error nothing catches', () => {
  it('stops the engines, saves the turn under way, tidies up and exits with a failure', async () => {
    const { proc, garage, marker, engine, port, exited, errors } = await core()
    const { socket, messages } = await openWindow(port)
    socket.send(JSON.stringify({ type: 'chat.send', chatId: 'main', text: 'hi' }))
    // The fake engine's reply has begun, and its turn can't end: it asks permission next.
    await until(() => messages.some((message) => message.type === 'chat.delta'), { what: 'the reply to stream' })
    proc.send({ boom: `can't reach ws://127.0.0.1/?token=${TOKEN} with ${TOKEN} or --api-key sk-abcdefgh12345678` })

    expect(await exited).toBe(1)
    expect(alive(engine)).toBe(false)
    expect(existsSync(marker)).toBe(true)
    const log = readFileSync(join(garage, 'chats', 'main', 'log.jsonl'), 'utf8')
    expect(log).toContain("I'll")
    expect(log).toContain('"Interrupted"')
    // Its lock and the command line's way in go too, as on a quit.
    expect(readdirSync(garage).filter((name) => /kothar\.lock|cli\.json/.test(name))).toEqual([])

    expect(errors()).toMatch(/Kothar: an unexpected error, so it stops: TypeError: can't reach .*\n\s+at .*unexpected-errors\.child\.ts/)
    for (const secret of [TOKEN, 'field-secret', 'sk-abcdefgh12345678']) expect(errors()).not.toContain(secret)
  })

  it('is no reason to stop when it is only the terminal or pipe that has gone, and a real one still ends it', async () => {
    const { proc, garage, engine, hears, exited } = await core()
    proc.stdout!.destroy()
    proc.stderr!.destroy()
    proc.send({ print: 50 })
    await hears('printed')
    proc.send({ boom: 'for real' })
    expect(await exited).toBe(1)
    expect(alive(engine)).toBe(false)
    expect(existsSync(join(garage, 'kothar.lock'))).toBe(false)
  })

  it('ends as a failure when a signal comes during the stop', async () => {
    const { proc, hears, exited } = await start(['stop', 'hangs', String(1 << 30)])
    proc.send({ boom: 'first' })
    await hears('stopping')
    proc.kill('SIGTERM')
    expect(await exited).toBe(1)
  })

  it.each(['ok', 'hangs', 'throws'])('stops once, whatever goes wrong meanwhile, and ends when the stop %s', async (how) => {
    const { proc, told, exited, errors } = await start(['stop', how])
    proc.send({ boom: 'first' })
    expect(await exited).toBe(1)
    expect(told.filter((message) => message.stopping)).toEqual([{ stopping: 1 }])
    expect(errors()).toContain('TypeError: first')
    // The twenty that follow don't fill the log.
    expect(errors().split('\n').filter((line) => line.startsWith('Kothar: ')).length).toBeLessThan(10)
    if (how === 'throws') expect(errors()).toContain('stopping failed: Error: stop broke')
  })
})

describe("a community extension's error nothing catches", () => {
  const logged = (errors: string) => errors.split('\n').filter((line) => line.startsWith('Kothar: '))

  it.each([
    ['timer', 'timer broke with --api-key'],
    ['listener', 'listener broke'],
    // The host call that refuses is Kothar's code, in the extension's timer.
    ['refused', 'Faulty needs an update'],
  ])("(%s) is logged and shown as the extension's, and only Kothar's own then stops it", async (how, text) => {
    const { proc, hears, engine, port, exited, errors } = await core(installFaulty)
    await hears('listening')
    const window = await openWindow(port)
    proc.send({ extension: how })
    await until(() => window.errors().length > 0, { what: 'the window to be told' })
    expect(window.errors()).toEqual([expect.stringContaining(`Faulty: ${text}`)])
    expect(alive(engine)).toBe(true)

    proc.send({ boom: "Kothar's own" })
    expect(await exited).toBe(1)
    expect(alive(engine)).toBe(false)
    const lines = logged(errors())
    expect(lines[0]).toContain(`Kothar: the extension Faulty failed, and Kothar carries on: Error: ${text}`)
    expect(lines[1]).toContain("an unexpected error, so it stops: TypeError: Kothar's own")
    for (const secret of ['sk-abcdefgh12345678', 'field-secret']) expect(errors()).not.toContain(secret)
  })

  it('that comes every millisecond is reported once', async () => {
    const { proc, hears, port, exited, errors } = await core(installFaulty)
    await hears('listening')
    const window = await openWindow(port)
    proc.send({ extension: 'often' })
    await hears('threw')
    expect(window.errors()).toEqual(['Faulty: again 1'])
    proc.send({ boom: "Kothar's own" })
    expect(await exited).toBe(1)
    expect(errors().match(/the extension Faulty failed/g)).toHaveLength(1)
  })

  it.each([
    ['socket', 'connect ECONNREFUSED'],
    ['text', 'something that is not an Error was thrown'],
  ])('is only logged when nothing says whose it is (%s)', async (how, text) => {
    const { proc, hears, engine, exited, errors } = await core(installFaulty)
    await hears('listening')
    proc.send({ extension: how })
    await until(() => errors().includes(text), { what: 'the log' })
    expect(errors()).toContain('and Kothar carries on')
    expect(alive(engine)).toBe(true)
    proc.send({ boom: "Kothar's own" })
    expect(await exited).toBe(1)
  })
})

describe('errorForLog', () => {
  it('keeps the kind, message and stack', () => {
    const text = errorForLog(new RangeError('too far'))
    expect(text).toMatch(/^RangeError: too far\n\s+at .*unexpected-errors\.test\.ts/)
  })

  it('leaves out what an error carries, and masks keys and the strings it is given', () => {
    const error = Object.assign(new Error('GET https://me:hunter22@host/x?api_key=abc\nfor a+b/c'), { spawnargs: ['--token', 'nope'] })
    const text = errorForLog(error, ['a+b/c', ''])
    expect(text).toContain('Error: GET https://me:•••@host/x?api_key=•••\nfor •••')
    expect(text).not.toContain('nope')
  })

  it('takes anything thrown', () => {
    expect(errorForLog('a string that may be a key')).toBe('something that is not an Error was thrown')
    expect(errorForLog(undefined)).toBe('something that is not an Error was thrown')
    const noStack = new Error('x')
    noStack.stack = undefined
    expect(errorForLog(noStack)).toBe('Error: x')
  })
})
