import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '../shared.ts'
import { DIFF_MAX_LINES, diffOfPatch, diffOfTexts, joinDiffs } from './edit-diff.ts'
import { claudeCode } from './claude-code.ts'
import { diffsOfContent } from './acp.ts'
import { diffsOfChanges } from './codex.ts'
import { diffsOfInput as openCodeDiffs } from './opencode.ts'
import { fakeMachine } from './test-machine.ts'

const numbered = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}`).join('\n') + '\n'

describe('edit diffs from what engines report', () => {
  it("shows an edit's old and new strings as removed and added lines, unnumbered since they're a part of the file", () => {
    const diff = diffOfTexts('/p/a.ts', 'const a = 1\nconst b = 2\nconst c = 3', 'const a = 1\nconst b = 20\nconst c = 3')
    expect(diff).toEqual({
      path: '/p/a.ts',
      hunks: [{ lines: [' const a = 1', '-const b = 2', '+const b = 20', ' const c = 3'] }],
      added: 1,
      removed: 1,
    })
  })

  it('numbers a whole file, keeps three lines beside each change and splits changes far apart', () => {
    const before = numbered(30)
    const after = before.replace('line 5\n', 'line five\n').replace('line 25\n', 'line twenty-five\n')
    const diff = diffOfTexts('/p/a.txt', before, after, { numbered: true })
    expect(diff.hunks.map((h) => [h.oldStart, h.newStart, h.lines.length])).toEqual([
      [2, 2, 8],
      [22, 22, 8],
    ])
    expect(diff.hunks[0]!.lines.slice(2, 6)).toEqual([' line 4', '-line 5', '+line five', ' line 6'])
    expect([diff.added, diff.removed]).toEqual([2, 2])
  })

  it('keeps the numbers and context of one change deep in a long file, and of changes at its very start and end', () => {
    const before = numbered(20_000)
    const deep = diffOfTexts('/p/a.txt', before, before.replace('line 15000\n', 'line X\n'), { numbered: true })
    expect(deep).toEqual({
      path: '/p/a.txt',
      hunks: [{ oldStart: 14997, newStart: 14997, lines: [' line 14997', ' line 14998', ' line 14999', '-line 15000', '+line X', ' line 15001', ' line 15002', ' line 15003'] }],
      added: 1,
      removed: 1,
    })
    const ends = diffOfTexts('/p/a.txt', 'a\nb\nc\nd\ne', 'A\nb\nc\nd\nE', { numbered: true })
    expect(ends.hunks).toEqual([{ oldStart: 1, newStart: 1, lines: ['-a', '+A', ' b', ' c', ' d', '-e', '+E'] }])
  })

  it("reads a unified patch's hunks with their numbers and skips its headers", () => {
    const patch = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -10,3 +10,4 @@ function f() {\n a\n-b\n+B\n+C\n c\n'
    expect(diffOfPatch('/p/x', patch)).toEqual({
      path: '/p/x',
      hunks: [{ oldStart: 10, newStart: 10, lines: [' a', '-b', '+B', '+C', ' c'] }],
      added: 2,
      removed: 1,
    })
    expect(diffOfPatch('/p/x', 'no hunks here')).toBeUndefined()
  })

  it('cuts a very large edit to a thousand lines, counting every line and saying how many it left out', () => {
    const diff = diffOfTexts('/p/big.txt', undefined, numbered(5000), { numbered: true, change: 'add' })
    expect(diff.hunks.flatMap((h) => h.lines)).toHaveLength(DIFF_MAX_LINES)
    expect(diff).toMatchObject({ change: 'add', added: 5000, removed: 0, omitted: 5000 - DIFF_MAX_LINES })
    const wide = diffOfTexts('/p/min.js', undefined, 'x'.repeat(50_000))
    expect(wide.hunks[0]!.lines[0]!.length).toBeLessThan(1100)
  })

  it("doesn't compare line by line when both sides are huge: the middle is all removed, then all added", () => {
    const diff = diffOfTexts('/p/a', numbered(3000), numbered(3000, 10_000), { numbered: true })
    expect([diff.added, diff.removed, diff.omitted]).toEqual([3000, 3000, 6000 - DIFF_MAX_LINES])
    expect(diff.hunks[0]!.lines.every((line) => line.startsWith('-'))).toBe(true)
    // Small enough to compare, the same two sides interleave where lines match.
    const small = diffOfTexts('/p/a', 'a\nb\nc\nd', 'a\nx\nc\ny', { numbered: true })
    expect(small.hunks[0]!.lines).toEqual([' a', '-b', '+x', ' c', '-d', '+y'])
  })

  it("joins a MultiEdit's edits into one file's diff, adding up their counts", () => {
    const joined = joinDiffs('/p/a', [diffOfTexts('/p/a', 'a', 'b'), diffOfTexts('/p/a', 'c\nd', 'e')])
    expect(joined.hunks).toHaveLength(2)
    expect([joined.added, joined.removed]).toEqual([2, 3])
  })

  it("reads ACP's diff blocks: a file's whole text before and after, none before for a new file", () => {
    const diffs = diffsOfContent([
      { type: 'content', content: { type: 'text', text: 'Edited' } },
      { type: 'diff', path: '/p/a', oldText: 'one\ntwo\n', newText: 'one\n2\n' },
      { type: 'diff', path: '/p/new', oldText: null, newText: 'hi\n' },
      { type: 'diff', path: '/p/same', oldText: 'x', newText: 'x' },
    ])
    expect(diffs).toEqual([
      { path: '/p/a', hunks: [{ oldStart: 1, newStart: 1, lines: [' one', '-two', '+2'] }], added: 1, removed: 1 },
      { path: '/p/new', change: 'add', hunks: [{ oldStart: 1, newStart: 1, lines: ['+hi'] }], added: 1, removed: 0 },
    ])
  })

  it("reads Codex's file changes: a new file's text, a deleted one's, and an update's patch", () => {
    const diffs = diffsOfChanges([
      { path: '/p/new.txt', kind: { type: 'add' }, diff: 'hi\n' },
      { path: '/p/old.txt', kind: { type: 'delete' }, diff: 'bye\n' },
      { path: '/p/a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -3 +3 @@\n-x\n+y\n' },
      { path: '/p/empty.txt', kind: { type: 'add' }, diff: '' },
    ])
    expect(diffs?.map((d) => [d.path, d.change, d.added, d.removed, d.hunks[0]!.newStart])).toEqual([
      ['/p/new.txt', 'add', 1, 0, 1],
      ['/p/old.txt', 'delete', 0, 1, 1],
      ['/p/a.ts', undefined, 1, 1, 3],
    ])
  })

  it("reads OpenCode's input: an edit's strings, a write's text, or its permission's patch", () => {
    expect(openCodeDiffs('/p/a', { filePath: '/p/a', oldString: 'a', newString: 'b' })?.[0]?.hunks).toEqual([{ lines: ['-a', '+b'] }])
    expect(openCodeDiffs('/p/a', { filePath: '/p/a', content: 'hi\n' })?.[0]).toMatchObject({ added: 1, hunks: [{ newStart: 1 }] })
    expect(openCodeDiffs('/p/a', { filepath: '/p/a', diff: '--- /p/a\n+++ /p/a\n@@ -0,0 +1,1 @@\n+hi\n' })?.[0]).toMatchObject({ added: 1 })
    expect(openCodeDiffs('/p/a', { filePath: '/p/a' })).toBeUndefined()
  })
})

describe("Claude Code's edits", () => {
  const session = () => {
    const fake = fakeMachine()
    const events: EngineEvent[] = []
    claudeCode.start(fake.machine, { cwd: '/tmp/project', instructions: '' }, (e) => e.type !== 'tools.listed' && events.push(e))
    const send = (message: unknown) => fake.stdout(JSON.stringify(message) + '\n')
    return { events, send }
  }
  const call = (id: string, name: string, input: unknown) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
  const result = (id: string, details: unknown, isError = false) => ({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: isError ? 'String not found' : 'The file has been updated.', is_error: isError }] },
    tool_use_result: details,
  })

  it("shows an Edit's change as it starts, then Claude Code's numbered patch once it's done", () => {
    const { events, send } = session()
    send(call('t1', 'Edit', { file_path: '/tmp/project/a.ts', old_string: 'let x = 1', new_string: 'let x = 2' }))
    send(
      result('t1', {
        filePath: '/tmp/project/a.ts',
        structuredPatch: [{ oldStart: 12, oldLines: 3, newStart: 12, newLines: 3, lines: [' // x', '-let x = 1', '+let x = 2', ' f(x)'] }],
      }),
    )
    const started = events.find((e) => e.type === 'tool.started')
    const done = events.find((e) => e.type === 'tool.completed')
    expect(started).toMatchObject({ diffs: [{ path: '/tmp/project/a.ts', hunks: [{ lines: ['-let x = 1', '+let x = 2'] }], added: 1, removed: 1 }] })
    expect(done).toMatchObject({ diffs: [{ hunks: [{ oldStart: 12, newStart: 12, lines: [' // x', '-let x = 1', '+let x = 2', ' f(x)'] }] }] })
  })

  it("shows a new file's whole text as added, and a MultiEdit's edits as one file", () => {
    const { events, send } = session()
    send(call('w', 'Write', { file_path: '/tmp/project/n.md', content: '# Title\n\nBody\n' }))
    send(result('w', { type: 'create', filePath: '/tmp/project/n.md', content: '# Title\n\nBody\n', structuredPatch: [] }))
    send(call('m', 'MultiEdit', { file_path: '/tmp/project/a', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }))
    const [write, multi] = events.filter((e) => e.type === 'tool.started')
    expect(write).toMatchObject({ diffs: [{ added: 3, removed: 0, hunks: [{ newStart: 1 }] }] })
    expect(events.find((e) => e.type === 'tool.completed')).toMatchObject({ diffs: [{ change: 'add', added: 3 }] })
    expect(multi).toMatchObject({ diffs: [{ added: 2, removed: 2 }] })
  })

  it('gives a failed edit no result diff, and other tools none at all', () => {
    const { events, send } = session()
    send(call('t1', 'Edit', { file_path: '/p/a', old_string: 'nope', new_string: 'x' }))
    send(result('t1', 'Error: String to replace not found', true))
    send(call('b', 'Bash', { command: 'ls' }))
    expect(events.find((e) => e.type === 'tool.completed')).not.toHaveProperty('diffs')
    expect(events.filter((e) => e.type === 'tool.started')[1]).not.toHaveProperty('diffs')
  })
})
