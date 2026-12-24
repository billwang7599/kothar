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

test('says an extension starting without a restart is starting, not that it waits for one', () => {
  expect(extensionStatus(info({ starting: true }), true)).toBe('Starting…')
  expect(extensionStatus(info({ starting: true, running: '1.0.0' }), true)).toBe('Starting…')
  expect(extensionStatus(info({}), true)).toBe('Starts when Kothar restarts.')
  expect(extensionStatus(info({ running: '1.0.0' }), true)).toBe('Running 1.0.0. Restart Kothar to run 1.1.0.')
  expect(extensionStatus(info({ running: '1.1.0' }), true)).toBeUndefined()
  // Stopped without a restart: its code no longer counts as loaded.
  expect(extensionStatus(info({}, false), true)).toBe('Off.')
})
