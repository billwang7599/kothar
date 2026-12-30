import { expect, test } from 'vitest'
import marketplace from './marketplace.tsx?raw'
import settings from './settings.tsx?raw'

// One window for every large popup: the same size, title, maximise and close, kept per id (popup-size.ts).
test('Settings and the Marketplace open in PopupFrame, with no window of their own', () => {
  for (const source of [settings, marketplace]) {
    expect(source).toContain('<PopupFrame')
    expect(source).not.toContain('<Dialog.Root')
  }
})
