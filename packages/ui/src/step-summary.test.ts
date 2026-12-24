// What a turn's folded steps say they did, in place of "N steps".
import { describe, expect, test } from 'vitest'
import type { ToolKind } from '@kothar/extension-api'
import type { Item } from './state.ts'
import { latestThought, stepSummary } from './step-summary.ts'
import { stepGroup } from './tool-labels.ts'

const tool = (name: string, summary: string, toolKind?: ToolKind, path?: string): Item => ({
  kind: 'tool',
  toolId: `${name}:${summary}`,
  name,
  summary,
  state: 'done',
  output: '',
  ...(toolKind && { toolKind }),
  ...(path && { path }),
})

describe('stepSummary', () => {
  test('names what happened, the most telling first', () => {
    expect(stepSummary([tool('Read', 'a.ts', 'read'), tool('Edit', 'a.ts', 'edit'), tool('Bash', 'npm test', 'shell')])).toBe(
      'Edited 1 file, ran 1 command, 1 more step',
    )
    expect(stepSummary([tool('Bash', 'ls', 'shell'), tool('Edit', 'b.ts', 'edit')])).toBe('Edited 1 file, ran 1 command')
  })

  test('edits and reads count files, not calls; the rest count calls', () => {
    const edits = [tool('Edit', 'a.ts', 'edit'), tool('Edit', 'a.ts', 'edit'), tool('Write', 'x', 'edit', 'b.ts')]
    expect(stepSummary(edits)).toBe('Edited 2 files')
    expect(stepSummary([tool('Read', 'a.ts', 'read'), tool('Read', 'b.ts', 'read')])).toBe('Read 2 files')
    expect(stepSummary([tool('Bash', 'npm test', 'shell'), tool('Bash', 'npm test', 'shell')])).toBe('Ran 2 commands')
    expect(stepSummary([tool('Grep', 'x', 'search')])).toBe('Searched once')
    expect(stepSummary([tool('Grep', 'x', 'search'), tool('Glob', 'y', 'search'), tool('WebFetch', 'u', 'fetch')])).toBe(
      'Searched 2 times, fetched 1 page',
    )
  })

  test('only two kinds are named; the rest are counted as more steps', () => {
    const steps = [
      tool('Edit', 'a.ts', 'edit'),
      tool('Bash', 'npm test', 'shell'),
      tool('Grep', 'x', 'search'),
      tool('Read', 'c.ts', 'read'),
      tool('Read', 'd.ts', 'read'),
    ]
    expect(stepSummary(steps)).toBe('Edited 1 file, ran 1 command, 3 more steps')
  })

  test('thinking is named only when it was all there was; other steps add to the count', () => {
    const thinking: Item = { kind: 'thinking', text: 'Hmm.' }
    const note: Item = { kind: 'note', text: 'Saved to memory' }
    expect(stepSummary([thinking, thinking])).toBe('Thought')
    expect(stepSummary([thinking, tool('Bash', 'ls', 'shell')])).toBe('Ran 1 command')
    expect(stepSummary([tool('Bash', 'ls', 'shell'), note])).toBe('Ran 1 command, 1 more step')
    expect(stepSummary([note, note])).toBe('2 steps')
  })

  test('Kothar’s own tools say what they were for, not "used 1 tool"', () => {
    expect(stepSummary([tool('mcp__kothar__spawn_subagent', '{}', 'mcp'), tool('mcp__kothar__spawn_subagent', '{}', 'mcp')])).toBe(
      'Started 2 subagents',
    )
    expect(stepSummary([tool('mcp__kothar__browser_open', 'x', 'mcp'), tool('mcp__kothar__search', 'q', 'mcp')])).toBe(
      'Used the browser, checked memory',
    )
    expect(stepSummary([tool('mcp__github__get_pull_request', '{}', 'mcp')])).toBe('Used 1 tool')
  })
})

test('failed and denied calls are left to the counts beside the summary', () => {
  const failed: Item = { ...tool('Bash', 'npm test', 'shell'), state: 'error' } as Item
  const denied = { ...tool('Edit', '.env', 'edit'), state: 'error', permission: { requestId: 'r', name: 'Edit', summary: '.env', input: {}, outcome: 'denied' } } as Item
  expect(stepSummary([tool('Read', 'a.ts', 'read'), failed, denied])).toBe('Read 1 file')
  expect(stepSummary([failed, failed])).toBe('2 steps')
})

describe('stepGroup', () => {
  test('the adapter’s kind wins; without one, the engine’s own tool names are read', () => {
    expect(stepGroup('Bash', 'other')).toBe('other')
    expect(stepGroup('Bash')).toBe('shell')
    expect(stepGroup('MultiEdit')).toBe('edit')
    expect(stepGroup('apply_patch')).toBe('edit')
    expect(stepGroup('mcp__x__y')).toBe('mcp')
    expect(stepGroup('kothar_read_note', 'mcp')).toBe('read')
    expect(stepGroup('something')).toBe('other')
  })
})

describe('latestThought', () => {
  test('the newest bold heading, else the newest finished sentence, as one plain line', () => {
    expect(latestThought('**Reading the code**\nI look.\n\n**Planning the fix**\nThen I')).toBe('Planning the fix')
    expect(latestThought('First I read it. Then the `tests` run.\nAnd then')).toBe('Then the tests run.')
    expect(latestThought('Just starting to')).toBe('Just starting to')
    expect(latestThought('')).toBe('')
  })
})
