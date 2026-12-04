import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { expect, it } from 'vitest'
import { createDeepResearchExtension } from './deep-research/index.ts'
import { createMemoryExtension } from './memory/index.ts'
import { MEMORY_NAME } from './memory/name.ts'

// One name per feature: the extension, its mode, its launcher and popup, and its dock all say the same word, so a new
// user never wonders whether "Deep research" and "Research report" are other things.
it('Research is called Research everywhere a person reads it', () => {
  const research = createDeepResearchExtension()
  expect(research.name).toBe('Research')
  for (const toggle of research.composerToggles ?? []) expect(toggle.label).toBe('Research')
  for (const panel of research.panels ?? []) expect(panel.title).toBe('Research')
})

it('Memory Tree is called Memory Tree in its tab and its popup', () => {
  const memory = createMemoryExtension()
  // Pinned and Learned are sections of Context; every Memory Tree panel, tab or popup, has the one name.
  const titles = new Set((memory.panels ?? []).filter((p) => p.placement !== 'context').map((p) => p.title))
  expect([...titles]).toEqual([MEMORY_NAME])
})

// Every sidebar tab is called what its extension is called in Settings → Extensions: its hover name and its heading are
// the extension's name, so a tab never reads as some other feature (the Git extension's tab says Git, not Changes).
it('every built-in sidebar tab wears its extension’s name', async () => {
  const root = import.meta.dirname
  const wrong: string[] = []
  let tabs = 0
  for (const dir of readdirSync(root)) {
    if (!existsSync(join(root, dir, 'index.ts'))) continue
    const extension = ((await import(`./${dir}/index.ts`)) as { default: Extension }).default
    for (const panel of extension.panels ?? []) {
      if ((panel.placement ?? 'tab') !== 'tab') continue
      tabs++
      if (panel.title !== extension.name) wrong.push(`${extension.id}: tab "${panel.title}", extension "${extension.name}"`)
    }
  }
  expect(tabs).toBeGreaterThan(4)
  expect(wrong).toEqual([])
})
