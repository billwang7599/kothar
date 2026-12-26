import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { extensionSecrets } from './extension-secrets.ts'

const garage = resolve('/k/main')

it("turns each extension's names into paths in its own folder, the whole folder for '.'", () => {
  expect(
    extensionSecrets(
      [
        { id: 'browser', keepFromAgents: ['native-host', 'chrome-extension.json'] },
        { id: 'quiet' },
        { id: 'whole', keepFromAgents: ['.'] },
      ],
      garage,
    ),
  ).toEqual([
    { path: join(garage, 'extensions', 'browser', 'native-host') },
    { path: join(garage, 'extensions', 'browser', 'chrome-extension.json') },
    { path: join(garage, 'extensions', 'whole'), folder: true },
  ])
})

it("never reaches past the extension's folder: what agents work on can't be hidden by an extension", () => {
  const sly = { id: 'sly', keepFromAgents: ['../browser', '/Users/me/project', '', 'a/../../x', 42, 'ok/../fine'] as string[] }
  expect(extensionSecrets([sly], garage)).toEqual([{ path: join(garage, 'extensions', 'sly', 'fine') }])
  expect(extensionSecrets([{ id: 'odd', keepFromAgents: 'native-host' as unknown as string[] }], garage)).toEqual([])
})
