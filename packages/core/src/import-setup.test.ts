// setup.import's spaces: made in the order the folders came (the dialog's list, newest first), only those made, so
// the dialog's Done opens the first.
import { expect, it } from 'vitest'
import { openImportSetup, type ImportSetupDeps, type SetupChoice } from './import-setup.ts'
import type { ChatInfo } from './shared.ts'

const choice = (folders: string[]): SetupChoice => ({ folders, servers: [], skills: [], instructions: [], commands: [], projectCommands: false, projectServers: false })

it('lists the spaces in the folders’ order, leaving out one that couldn’t be made', async () => {
  const made: string[] = []
  const deps: ImportSetupDeps = {
    createChat: (spec) => {
      const folder = spec.folders![0]!
      if (folder === '/code/newest') throw new Error('The folder is gone')
      made.push(folder)
      return { id: `id-${made.length}` } as ChatInfo
    },
    linkInstructions: () => [],
    appendInstructions: () => {},
    importers: () => [],
    contextChanged: () => {},
    projectCommands: async () => [],
  }
  const result = await openImportSetup(deps).apply(choice(['/code/newest', '/code/taken', '/code/older']))
  expect(made).toEqual(['/code/taken', '/code/older'])
  expect(result.spaces).toEqual(['id-1', 'id-2'])
  expect(result.skipped).toEqual(['newest: The folder is gone'])
})
