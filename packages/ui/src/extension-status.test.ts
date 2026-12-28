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

test('says what an extension waits for: its first start, or its new version', () => {
  expect(extensionStatus(info({}), true)).toBe('Starts when Kothar restarts.')
  expect(extensionStatus(info({ running: '1.0.0' }), true)).toBe('Running 1.0.0. Restart Kothar to run 1.1.0.')
  expect(extensionStatus(info({ running: '1.1.0' }), true)).toBeUndefined()
  expect(extensionStatus(info({}, false), true)).toBe('Off.')
})
