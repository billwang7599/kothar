import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { MAX_BYTES, openScrollDebug, SCROLL_DEBUG_FILE } from './scroll-debug.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const setup = (debug: boolean) => {
  const chatsDir = mkdtempSync(join(tmpdir(), 'kothar-scroll-debug-'))
  dirs.push(chatsDir)
  mkdirSync(join(chatsDir, 'c1'))
  let on = debug
  const record = openScrollDebug({ chatsDir, has: (id) => id === 'c1', debugMode: () => on })
  return { chatsDir, record, file: join(chatsDir, 'c1', SCROLL_DEBUG_FILE), turn: (to: boolean) => void (on = to) }
}

test("Debug mode on: a batch is kept as lines in the chat's own folder", () => {
  const { record, file } = setup(true)
  record('c1', ['{"t":1,"k":"wheel"}', '{"t":2,"k":"scroll"}'])
  record('c1', ['{"t":3,"k":"put"}'])
  expect(readFileSync(file, 'utf8')).toBe('{"t":1,"k":"wheel"}\n{"t":2,"k":"scroll"}\n{"t":3,"k":"put"}\n')
})

test('Debug mode off: nothing is kept', () => {
  const { record, file, turn } = setup(false)
  record('c1', ['{"t":1}'])
  expect(existsSync(file)).toBe(false)
  turn(true)
  record('c1', ['{"t":2}'])
  turn(false)
  record('c1', ['{"t":3}'])
  expect(readFileSync(file, 'utf8')).toBe('{"t":2}\n')
})

test("Only a chat Kothar knows, and only lines: nothing outside the chat's folder, no line breaks", () => {
  const { chatsDir, record, file } = setup(true)
  record('../c1', ['{"t":1}'])
  record('c2', ['{"t":1}'])
  record('c1', 'not a list')
  record(42, ['{"t":1}'])
  expect(existsSync(file)).toBe(false)
  expect(existsSync(join(chatsDir, SCROLL_DEBUG_FILE))).toBe(false)
  record('c1', ['{"t":1}', 7, 'two\nlines', '{"t":2}'])
  expect(readFileSync(file, 'utf8')).toBe('{"t":1}\n{"t":2}\n')
})

test('A file past its size is moved aside and started again', () => {
  const { chatsDir, record, file } = setup(true)
  writeFileSync(file, 'x'.repeat(MAX_BYTES + 1))
  record('c1', ['{"t":1}'])
  expect(readFileSync(file, 'utf8')).toBe('{"t":1}\n')
  expect(existsSync(join(chatsDir, 'c1', 'scroll-debug.old.jsonl'))).toBe(true)
})
