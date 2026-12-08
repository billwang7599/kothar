import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'

// Effects written before the "avoid effects" rule (DESIGN.md, Effects), per file under packages/ui/src. The lint rule
// in .oxlintrc.json is off for these files, so this count keeps them from growing. Removed one? Lower its number; at
// 0, drop the file here and from the rule's list in .oxlintrc.json. EFFECTS-AUDIT.md says which to remove first.
const GRANDFATHERED: Record<string, number> = {
  'carryover.tsx': 1,
  'chat-image.tsx': 1,
  'chat.tsx': 7,
  'chat/attachments.tsx': 1,
  'chat/composer.tsx': 2,
  'chat/message-details.tsx': 1,
  'chat/note-view.tsx': 1,
  'chat/question.tsx': 1,
  'chat/quote.tsx': 2,
  'chat/reply-actions.tsx': 2,
  'chat/slash-skills.tsx': 2,
  'chat/tool-frame.tsx': 4,
  'chat/use-attachments.ts': 2,
  'chat/worker-review.tsx': 1,
  'command-palette.tsx': 1,
  'connection.ts': 1,
  'context-panel.tsx': 2,
  'controls.tsx': 6,
  'diff-view.tsx': 7,
  'engine-state.tsx': 1,
  'extension-breadcrumb.tsx': 1,
  'extension-dock.tsx': 4,
  'extension-popups.tsx': 5,
  'extension-view.tsx': 6,
  'file-links.tsx': 1,
  'folder-copies.tsx': 1,
  'get-started.tsx': 1,
  'html-frame.tsx': 3,
  'import-projects.tsx': 3,
  'inbox-popup.tsx': 4,
  'inbox.ts': 1,
  'main.tsx': 14,
  'markdown-editor.tsx': 4,
  'marketplace.tsx': 6,
  'panel-tabs.tsx': 2,
  'recent-chats.test.tsx': 1,
  // The panel fetch moved here from the Context tab's file when the tab went.
  'right-sidebar.tsx': 1,
  'search.tsx': 2,
  'settings.tsx': 2,
  'settings/extension-tabs.tsx': 1,
  'settings/extensions.tsx': 2,
  'settings/full-disk-access.tsx': 1,
  'settings/profiles.tsx': 1,
  'settings/tool-cost.tsx': 1,
  'sheet.ts': 2,
  'shortcuts.ts': 2,
  'sidebar.tsx': 4,
  'unread.ts': 1,
}

const root = import.meta.dirname
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(entry.name) ? [relative(root, path)] : []
  })
const effectsIn = (file: string) => readFileSync(join(root, file), 'utf8').match(/\buse(Layout)?Effect\(/g)?.length ?? 0

test('no file has more effects than before the rule, and the counts stay tight', () => {
  const now = Object.fromEntries(sources(root).flatMap((file) => (effectsIn(file) ? [[file, effectsIn(file)]] : [])))
  expect(now).toEqual(GRANDFATHERED)
})

test('the lint rule is off for exactly the grandfathered files', () => {
  const config = JSON.parse(readFileSync(join(root, '../../../.oxlintrc.json'), 'utf8'))
  const off = config.overrides.find((o: { rules: Record<string, unknown> }) => o.rules['no-restricted-imports'] === 'off')
  expect([...off.files].sort()).toEqual(Object.keys(GRANDFATHERED).map((file) => `packages/ui/src/${file}`).sort())
})
