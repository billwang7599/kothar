// @vitest-environment jsdom
// What first run knows: whether setup is done, and the old Get started checklist's keys carried over and retired.
import { beforeEach, expect, test } from 'vitest'
import type { ChatInfo, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { readiness } from './engine-state.tsx'
import { engineReady, finishSetup, foundText, setupFinished, setUpDone } from './setup-parts.tsx'

beforeEach(() => localStorage.clear())

const engine = (id: string, change: Partial<EngineInfo> = {}): EngineInfo => ({
  id,
  name: id,
  enabled: false,
  installed: false,
  signedIn: false,
  ...change,
})
const off = engine('gamma', { installed: true, signedIn: true })
const ready = engine('delta', { installed: true, signedIn: true, enabled: true })
const space = { id: 's1', name: 'Space', folders: [], files: [], engine: 'fake', archived: false } as unknown as ChatInfo
const home = { ...space, id: 'main', extension: 'home' } as ChatInfo
const subagent = { ...space, id: 's2', parentId: 's1' } as ChatInfo

test('readiness follows the active account, and setup is done with a ready engine and a space of the user’s own', () => {
  const accounts = { engine: 'delta', active: 'work', accounts: [{ id: 'work', kind: 'login', signedIn: false }] } as EngineAccounts
  expect(readiness(ready, accounts)).toBe('signedOut')
  expect(engineReady([ready], [accounts])).toBe(false)
  expect(engineReady([ready], [])).toBe(true)
  expect(setUpDone([ready], [], [home])).toBe(false)
  expect(setUpDone([ready], [], [home, subagent])).toBe(false)
  expect(setUpDone([ready], [], [home, space])).toBe(true)
  expect(setUpDone([off], [], [space])).toBe(false)
})

test('gone through to the end, setup is done with a ready engine and no space', () => {
  expect(setupFinished()).toBe(false)
  finishSetup()
  expect(setupFinished()).toBe(true)
  expect(setUpDone([ready], [], [home])).toBe(true)
  expect(setUpDone([off], [], [home])).toBe(false)
})

test.each([['kothar.getStarted.dismissed'], ['kothar.getStarted.home']])(
  'the old Get started key %s carries over once as setup done, and goes',
  (key) => {
    localStorage.setItem(key, 'true')
    expect(setupFinished()).toBe(true)
    expect(localStorage.getItem(key)).toBeNull()
    expect(localStorage.getItem('kothar.setup.done')).toBe('true')
    expect(setUpDone([ready], [], [])).toBe(true)
  },
)

test('old Get started keys that never said yes are cleaned up without counting', () => {
  localStorage.setItem('kothar.getStarted.dismissed', 'false')
  expect(setupFinished()).toBe(false)
  expect(localStorage.getItem('kothar.getStarted.dismissed')).toBeNull()
  expect(Object.keys(localStorage).filter((k) => k.startsWith('kothar.getStarted.'))).toEqual([])
})

test('what setup says it found', () => {
  expect(foundText(3, { servers: [{}, {}], skills: [], instructions: [{ path: '/u/.claude/CLAUDE.md' }] } as never)).toBe(
    'Found 3 projects, 2 MCP servers and your CLAUDE.md from your other agent apps.',
  )
  expect(foundText(1, undefined)).toBe('Found 1 project from your other agent apps.')
})
