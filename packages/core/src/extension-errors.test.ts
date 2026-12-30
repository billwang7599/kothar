import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { ReplacedCopyError } from './extension-copy.ts'
import { openExtensionErrors, QUIET_MS } from './extension-errors.ts'

const COMMUNITY = '/Users/me/Library/Application Support/Kothar/community'
const notes = { id: 'notes', name: 'Notes', dir: `${COMMUNITY}/notes` }
const git = { id: 'git', name: 'Git', dir: `${COMMUNITY}/git` }
const KOTHAR = 'at send (file:///Applications/Kothar.app/main.mjs:10:5)'
const NODE = 'at listOnTimeout (node:internal/timers:685:17)'
const frame = (dir: string, file = 'main.mjs') => `at tick (${pathToFileURL(`${dir}/${file}`).href}?at=1-a:4:9)`

function failed(message: string, frames: string[], fields: object = {}) {
  const error = Object.assign(new Error(message), fields)
  error.stack = [`Error: ${message}`, ...frames.map((line) => `    ${line}`)].join('\n')
  return error
}

function open(installed = [notes, git]) {
  let time = 0
  const lines: string[] = []
  const shown: string[] = []
  const errors = openExtensionErrors({ log: (line) => lines.push(line), now: () => time, secrets: () => ['the-token'] })
  errors.watch(installed)
  errors.showWith((id) => shown.push(id))
  return { ...errors, lines, shown, pass: (ms: number) => (time += ms) }
}

it("names the extension by its folder, in any frame's place and form", () => {
  const { carriesOn, shown } = open()
  expect(carriesOn(failed('x', [frame(notes.dir), NODE]))).toBe(true)
  // Kothar's code, called from the extension's.
  expect(carriesOn(failed('x', [KOTHAR, `at async ${pathToFileURL(`${git.dir}/main.mjs`).href}?at=1:1:1`]))).toBe(true)
  expect(shown).toEqual(['notes', 'git'])
  // A file it required has a plain path, and code it made with eval its maker's.
  for (const line of [`at f (${git.dir}/lib.cjs:1:1)`, `at ${git.dir}/lib.cjs:1:1`, `at eval (eval at f (${pathToFileURL(git.dir).href}/main.mjs?at=1:1:1), <anonymous>:1:7)`]) {
    const { carriesOn, shown } = open()
    expect(carriesOn(failed('x', [line]))).toBe(true)
    expect(shown).toEqual(['git'])
  }
})

it("leaves Kothar's own to stop it", () => {
  const { carriesOn, lines } = open()
  expect(carriesOn(failed('x', [KOTHAR, NODE]))).toBe(false)
  // Core extensions are Kothar.
  expect(carriesOn(failed('x', ['at f (file:///Applications/Kothar.app/extensions/memory/index.mjs:1:1)']))).toBe(false)
  // A folder that only starts the same, and one that isn't on.
  expect(carriesOn(failed('x', [frame(`${COMMUNITY}/git-extra`)]))).toBe(false)
  // Words that quote a path or a whole stack.
  expect(carriesOn(failed(`can't read ${git.dir}/main.mjs:1:1\n    ${frame(git.dir)}`, [KOTHAR]))).toBe(false)
  // Node's error, thrown on by Kothar's code, and one of nobody's with no code.
  expect(carriesOn(failed('x', [KOTHAR], { code: 'ECONNRESET' }))).toBe(false)
  expect(carriesOn(failed('x', [NODE]))).toBe(false)
  expect(carriesOn(failed('x', []))).toBe(false)
  expect(lines).toEqual([])
})

it('carries on after a call from a copy that was replaced, and tells nobody: it was logged as it was refused', () => {
  const { carriesOn, lines, shown } = open()
  expect(carriesOn(new ReplacedCopyError('replaced'))).toBe(true)
  expect([...lines, ...shown]).toEqual([])
})

it('knows an extension by the folder a link leads to, as Node names it', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar extension-errors-')))
  try {
    mkdirSync(join(dir, 'real'))
    symlinkSync(join(dir, 'real'), join(dir, 'linked'))
    const { carriesOn } = open([{ id: 'linked', name: 'Linked', dir: join(dir, 'linked') }])
    expect(carriesOn(failed('x', [frame(join(dir, 'real'))]))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it("carries on after a real network error of Node's, without blaming an extension", async () => {
  const error = await new Promise((resolve) => connect(1, '127.0.0.1').on('error', resolve))
  const { carriesOn, lines, shown } = open([])
  expect(carriesOn(error)).toBe(true)
  expect(lines[0]).toContain('ECONNREFUSED')
  expect(shown).toEqual([])
})

it('takes something thrown that is no error for an extension’s only while one is on', () => {
  expect(open([]).carriesOn('text')).toBe(false)
  for (const thrown of ['text', undefined, null, { code: 'x' }]) expect(open().carriesOn(thrown)).toBe(true)
})

it('reports each extension once in a while, and says how many it left out', () => {
  const { carriesOn, lines, shown, pass } = open()
  for (let i = 0; i < 1000; i++) expect(carriesOn(failed('x', [frame(git.dir)]))).toBe(true)
  carriesOn(failed('the-token', [frame(notes.dir)]))
  expect(shown).toEqual(['git', 'notes'])
  expect(lines[1]).toContain('Error: •••')
  pass(QUIET_MS)
  carriesOn(failed('x', [frame(git.dir)]))
  expect(shown).toEqual(['git', 'notes', 'git'])
  expect(lines).toHaveLength(3)
  expect(lines[2]).toContain('the extension Git failed, and Kothar carries on (and 999 more since the last one here): Error: x')
})

it('never throws, whatever goes wrong with the reporting or the error', () => {
  const broken = vi.fn(() => {
    throw new Error('broken')
  })
  const errors = openExtensionErrors({ log: broken })
  errors.watch([git])
  errors.showWith(broken)
  expect(errors.carriesOn(failed('x', [frame(git.dir)]))).toBe(true)
  // The user is told even when the log fails.
  expect(broken).toHaveBeenCalledTimes(2)
  const unreadable = Object.defineProperty(new Error('x'), 'stack', { get: broken })
  expect(errors.carriesOn(unreadable)).toBe(false)
})
