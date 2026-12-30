import type { ExtensionInfo } from '@kothar/core/shared'
import { expect, test } from 'vitest'
import { extensionStatus } from './marketplace.tsx'

const info = (community: Partial<NonNullable<ExtensionInfo['community']>>, enabled = true): ExtensionInfo =>
  ({
    id: 'board',
    name: 'Board',
    description: '',
    enabled,
    settings: [],
    values: {},
    community: { version: '1.1.0', author: 'Someone', uses: [], source: 'local', ...community },
  }) as ExtensionInfo

test('says what an extension waits for: its start, being free, a restart for one that needs it, or its new version', () => {
  expect(extensionStatus(info({ switching: {} }), true)).toBe('Starting…')
  expect(extensionStatus(info({ running: '1.0.0', switching: {} }), true)).toBe('Updating…')
  expect(extensionStatus(info({ running: '1.0.0', switching: { waitsFor: 'you answer it in Blog' } }), true)).toBe('Running 1.0.0. Updates to 1.1.0 when you answer it in Blog.')
  expect(extensionStatus(info({}), true)).toBe('Starts when Kothar restarts.')
  expect(extensionStatus(info({ running: '1.0.0' }), true)).toBe('Running 1.0.0. Restart Kothar to run 1.1.0.')
  expect(extensionStatus(info({ running: '1.1.0' }), true)).toBeUndefined()
  // Off, nothing of it runs, whatever this run loaded.
  expect(extensionStatus(info({}, false), true)).toBe('Off.')
  expect(extensionStatus(info({ running: '1.1.0' }, false), true)).toBe('Off.')
})
