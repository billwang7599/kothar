// @vitest-environment jsdom
// What first run knows: whether setup is done, from the main folder's settings.json, and the window's old keys dropped.
import { beforeEach, expect, test } from 'vitest'
import type { ChatInfo, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { readiness } from './engine-state.tsx'
import mainSource from './main.tsx?raw'
import { engineReady, extensionsSetUp, foundText, opensWorkspace, retireSetupKeys, setupFinished, setUpDone } from './setup-parts.tsx'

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
  expect(setUpDone([ready], [], [home], undefined)).toBe(false)
  expect(setUpDone([ready], [], [home, subagent], undefined)).toBe(false)
  expect(setUpDone([ready], [], [home, space], undefined)).toBe(true)
  expect(setUpDone([off], [], [space], undefined)).toBe(false)
})

test('General, there from the start, doesn’t count as having been here before', () => {
  const general = { ...space, id: 'main', name: 'General' } as ChatInfo
  expect(setUpDone([ready], [], [general], undefined)).toBe(false)
  expect(opensWorkspace([ready], [general], undefined)).toBe(false)
  expect(opensWorkspace([ready], [general, space], undefined)).toBe(true)
  expect(opensWorkspace([ready], [general], { done: true })).toBe(true)
})

test('gone through to the end in this main folder, setup is done with a ready engine and no space', () => {
  expect(setupFinished(undefined)).toBe(false)
  expect(setupFinished({ extensions: 'on' })).toBe(false)
  expect(setupFinished({ done: true })).toBe(true)
  expect(setUpDone([ready], [], [home], { done: true })).toBe(true)
  expect(setUpDone([off], [], [home], { done: true })).toBe(false)
})

test('an empty main folder is never set up, whatever this window kept before; those keys are dropped', () => {
  for (const key of ['kothar.setup.done', 'kothar.getStarted.dismissed', 'kothar.getStarted.home']) localStorage.setItem(key, 'true')
  localStorage.setItem('kothar.setup.extensions', 'installed')
  expect(setUpDone([ready], [], [home], undefined)).toBe(false)
  retireSetupKeys()
  expect(Object.keys(localStorage)).toEqual([])
})

test('a returning user opens into the workspace with an engine on, ready or not; a new user, or every engine off, gets setup', () => {
  const signedOut = engine('delta', { installed: true, enabled: true })
  const missing = engine('delta', { enabled: true })
  expect(opensWorkspace([signedOut], [home, space], undefined)).toBe(true)
  expect(opensWorkspace([missing], [home], { done: true })).toBe(true)
  expect(opensWorkspace([signedOut], [home], undefined)).toBe(false)
  expect(opensWorkspace([off], [home, space], undefined)).toBe(false)
  // Setup itself still isn't done: Settings keeps offering it until an engine is ready.
  expect(setUpDone([signedOut], [], [home, space], undefined)).toBe(false)
})

test('what setup says it found', () => {
  expect(foundText(3, { servers: [{}, {}], skills: [], instructions: [{ path: '/u/.claude/CLAUDE.md' }] } as never)).toBe(
    'Found 3 projects, 2 MCP servers and your CLAUDE.md from your other agent apps.',
  )
  expect(foundText(1, undefined)).toBe('Found 1 project from your other agent apps.')
})

test('someone who dealt with community extensions in setup, when it had their switch, still isn’t shown them on Home', () => {
  expect(extensionsSetUp(undefined)).toBe(false)
  expect(extensionsSetUp({ done: true })).toBe(false)
  expect(extensionsSetUp({ extensions: 'on' })).toBe(true)
  expect(extensionsSetUp({ extensions: 'installed' })).toBe(true)
  expect(mainSource).toContain('suggest={marketplaceOn && !extensionsSetUp(state.workFolder.setup)}')
})
