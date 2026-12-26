import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionContext } from '@kothar/extension-api'
import { afterAll, expect, test } from 'vitest'
import type { Chat } from './chat.ts'
import { openInstructionParts } from './instruction-parts.ts'

const chat = { dir: mkdtempSync(join(tmpdir(), 'kothar-parts-')), info: { id: 'c1' } } as unknown as Chat
afterAll(() => rmSync(chat.dir, { recursive: true, force: true }))

const ext = (id: string, contextInstructions: Extension['contextInstructions']): Extension => ({
  id,
  name: id.toUpperCase(),
  description: '',
  enabledByDefault: true,
  contextInstructions,
})

const partsWith = (extensions: Extension[]) => {
  const errors: [string, string][] = []
  const { instructionPartsOf } = openInstructionParts({
    contextItems: () => [],
    roleOf: () => undefined,
    workerInstructions: () => undefined,
    detailOf: () => ({ id: 'c1' }) as never,
    memoryExtension: () => undefined,
    watchersOf: (hook) => extensions.filter((extension) => extension[hook]),
    contextOf: () => ({}) as ExtensionContext,
    extensionError: (extension, error) => errors.push([extension.id, (error as Error).message]),
  })
  return { parts: instructionPartsOf(chat, { zoomable: true }), errors }
}

test("every extension's contextInstructions blocks reach the parts, checked and trimmed, in load order", () => {
  const { parts, errors } = partsWith([
    ext('a', () => [
      { title: 'Rules', text: '  RULES  ' },
      { title: 'Notes', text: '   ', counted: 'own' },
      { title: 'Early', text: 'EARLY', place: 'before-agents', counted: 'own' },
    ]),
    ext('b', () => undefined),
    ext('c', () => 'text' as never),
    ext('d', () => [{ title: 'Facts', text: 'FACTS' }]),
    ext('e', () => {
      throw new Error('boom')
    }),
  ])
  expect(parts.blocks).toEqual([
    { extension: 'a', title: 'Rules', text: 'RULES', place: 'after-agents', counted: 'context' },
    { extension: 'a', title: 'Early', text: 'EARLY', place: 'before-agents', counted: 'own' },
    { extension: 'd', title: 'Facts', text: 'FACTS', place: 'after-agents', counted: 'context' },
  ])
  expect(errors).toEqual([
    ['c', 'contextInstructions must return a list of blocks'],
    ['e', 'boom'],
  ])
})

test('no blocks, no blocks part', () => {
  expect(partsWith([]).parts.blocks).toBeUndefined()
})
