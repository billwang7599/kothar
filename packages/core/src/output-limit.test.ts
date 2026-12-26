// What Kothar does with a program that won't stop printing. The limit here is small, so nothing has to print 256 MB.
import { describe, expect, it, vi } from 'vitest'
import { claudeCode } from './adapters/claude-code.ts'
import { onJsonLines } from './adapters/jsonl.ts'
import { fakeProc } from './adapters/test-machine.ts'
import { createLocalMachine } from './machine.ts'
import { TOO_LONG_LINE } from './output-limit.ts'

vi.mock('./output-limit.ts', async (original) => ({ ...(await original<typeof import('./output-limit.ts')>()), MAX_OUTPUT_CHARS: 200_000 }))

const node = process.execPath
const cwd = process.cwd()
// Prints for ever, and takes being stopped as a success.
const ENDLESS = `process.on('SIGTERM', () => process.exit(0)); const more = () => process.stdout.write('x'.repeat(50000), more); more()`

describe('a command that never stops printing', () => {
  it('is stopped, and gives a plain error and no output rather than a part of it', async () => {
    const seen: number[] = []
    const result = await createLocalMachine().run(node, ['-e', ENDLESS], { cwd, timeoutMs: 60_000, onStdout: (chunk) => seen.push(chunk.length) })
    expect(result).toEqual({ code: null, stdout: '', stderr: `${node} printed more than 256 MB, so Kothar stopped it.` })
    expect(seen.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(200_000)
  })

  it('leaves one that prints up to the limit alone', async () => {
    const result = await createLocalMachine().run(node, ['-e', `process.stdout.write('x'.repeat(200000))`], { cwd, timeoutMs: 60_000 })
    expect(result.code).toBe(0)
    expect(result.stdout).toHaveLength(200_000)
  })
})

describe('an engine line that never ends', () => {
  const read = () => {
    const fake = fakeProc()
    const kill = vi.fn()
    const messages: unknown[] = []
    const lines = onJsonLines({ ...fake.proc, kill }, (msg) => messages.push(msg))
    return { ...fake, kill, messages, flush: lines.flush }
  }

  it('stops the engine once, saying why, and reads nothing after it', () => {
    const r = read()
    r.stdout('{"a":1}\n{"b":"')
    for (let i = 0; i < 6; i++) r.stdout('x'.repeat(50_000))
    r.stdout('"}\n{"c":3}\n')
    r.flush()
    expect(r.messages).toEqual([{ a: 1 }])
    expect(r.kill.mock.calls).toEqual([[TOO_LONG_LINE]])
  })

  it('counts each line by itself, so long ones one after another are all read', () => {
    const r = read()
    for (let i = 0; i < 4; i++) {
      r.stdout('{"a":"' + 'x'.repeat(90_000))
      r.stdout('x'.repeat(90_000) + '"}\n')
    }
    expect(r.messages).toHaveLength(4)
    expect(r.kill).not.toHaveBeenCalled()
  })

  it("ends the engine's turn with that reason, though the engine exits as if all was well", async () => {
    const machine = createLocalMachine()
    const spawnEndless = { ...machine, canSandbox: true, spawn: () => machine.spawn(node, ['-e', ENDLESS], { cwd }) }
    const ended = await new Promise((resolve) => {
      claudeCode.start(spawnEndless, { cwd, instructions: '' } as any, (event) => event.type === 'session.ended' && resolve(event))
    })
    expect(ended).toMatchObject({ type: 'session.ended', error: TOO_LONG_LINE })
  })
})
