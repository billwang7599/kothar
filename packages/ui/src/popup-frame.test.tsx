import { expect, test } from 'vitest'
import inbox from './inbox-popup.tsx?raw'
import marketplace from './marketplace.tsx?raw'
import settings from './settings.tsx?raw'

// One window for every large popup: the same size, title, maximise and close, kept per id (popup-size.ts).
test('Settings, the Marketplace and the Inbox open in PopupFrame, with no window of their own', () => {
  for (const source of [settings, marketplace, inbox]) {
    expect(source).toContain('<PopupFrame')
    expect(source).not.toContain('<Dialog.Root')
  }
})
