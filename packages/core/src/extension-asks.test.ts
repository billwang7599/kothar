import type { ExtensionUse } from '@kothar/extension-api'
import { expect, it } from 'vitest'
import { type Asks, asksBeyond, asksForMore, type NewAsks } from './extension-asks.ts'

const asks = (uses: ExtensionUse[], background?: boolean): Asks => ({ uses, ...(background !== undefined && { background }) })

it.each<[string, Asks, Asks | undefined, NewAsks]>([
  ['the same', asks(['panels', 'run']), asks(['run', 'panels']), { added: [] }],
  ['less', asks(['panels']), asks(['panels', 'run'], true), { added: [] }],
  ['another use', asks(['panels', 'run']), asks(['panels']), { added: ['run'] }],
  ['running in the background', asks(['panels'], true), asks(['panels']), { added: [], background: true }],
  ['both', asks(['run'], true), asks([], false), { added: ['run'], background: true }],
  ['the background it had', asks(['panels'], true), asks(['panels'], true), { added: [] }],
  // memory gives an extension its chat files already (allowedBy), so naming them asks for nothing new.
  ['chat files, with memory approved', asks(['memory', 'chatFiles']), asks(['memory']), { added: [] }],
  ['memory, with chat files approved', asks(['memory', 'chatFiles']), asks(['chatFiles']), { added: ['memory'] }],
  ['anything, never approved', asks(['panels'], true), undefined, { added: ['panels'], background: true }],
  ['nothing, never approved', asks([]), undefined, { added: [] }],
])('asking for %s', (_, next, approved, expected) => {
  expect(asksBeyond(next, approved)).toEqual(expected)
  expect(asksForMore(next, approved)).toBe(expected.added.length > 0 || expected.background === true)
})
