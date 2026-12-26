import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'

// Text in the window goes through the parts that can't overflow (text-row.tsx: TextRow, Text, PathText; DESIGN.md →
// Text that always fits), not through truncate, whitespace-nowrap or min-w-0 written by hand on it. What was written
// before that rule is counted per file here, so it can only go down. Moved some? Lower the file's number; at 0, drop it.
// A new file, or one more in an old one, fails: use the parts, or give them the kind that's missing.
const GRANDFATHERED: Record<string, number> = {
  'actions-list.tsx': 2,
  'banners.tsx': 5,
  'carryover.tsx': 1,
  'chat-image.tsx': 2,
  'chat/above-composer.tsx': 2,
  'chat/attachments.tsx': 3,
  'chat/changes-line.tsx': 12,
  'chat/composer.tsx': 4,
  'chat/edit-diff.tsx': 2,
  'chat/empty-chat.tsx': 1,
  'chat/find.tsx': 1,
  'chat/header-gives-way.ts': 1,
  'chat/header.tsx': 2,
  'chat/message-actions.tsx': 1,
  'chat/message-menu.tsx': 1,
  'chat/missing-folders.tsx': 1,
  'chat/model-picker.tsx': 1,
  'chat/parts.tsx': 1,
  'chat/permission.tsx': 2,
  'chat/queued-messages.tsx': 5,
  'chat/quote.tsx': 2,
  'chat/slash-skills.tsx': 3,
  'chat/space-folders.tsx': 3,
  'chat/tool-frame-late.tsx': 2,
  'chat/tool-frame.tsx': 3,
  'chat/transcript-items.tsx': 27,
  'chat/usage-card.tsx': 4,
  'chat/usage-meter.tsx': 2,
  'computers/section.tsx': 6,
  'context-panel.tsx': 16,
  'controls.tsx': 9,
  'damaged-spaces.tsx': 3,
  'diff-view.tsx': 13,
  'empty-state.tsx': 1,
  'engine-state.tsx': 1,
  'extension-breadcrumb.tsx': 7,
  'extension-icicle.tsx': 6,
  'extension-search.tsx': 2,
  'extension-view.tsx': 37,
  'folder-copies.tsx': 3,
  'html-frame.tsx': 4,
  'import-projects.tsx': 4,
  'inbox-popup.tsx': 5,
  'key-hints.tsx': 1,
  'markdown-editor-view.tsx': 1,
  'market-item.tsx': 7,
  'market-page.tsx': 1,
  'market-updates.tsx': 1,
  'marketplace.tsx': 3,
  'menu.tsx': 1,
  'name-dialog.tsx': 1,
  'name-field.tsx': 1,
  'panel-tabs.tsx': 2,
  'phone/home-screen.tsx': 1,
  'phone/start.tsx': 1,
  'search.tsx': 8,
  'settings.tsx': 4,
  'settings/accounts.tsx': 1,
  'settings/acp-agents.tsx': 2,
  'settings/extensions.tsx': 1,
  'settings/phone.tsx': 2,
  'settings/rows.tsx': 2,
  'settings/tool-cost.tsx': 1,
  'settings/usage.tsx': 1,
  'setup-parts.tsx': 1,
  'shared-classes.ts': 4,
  'sidebar-nav.tsx': 2,
  'sidebar.tsx': 6,
  'slider.tsx': 1,
  'ssh-hosts.tsx': 1,
  'word-clamp.tsx': 1,
}

// The parts themselves.
const PARTS = ['text-row.tsx', 'path-label.tsx']

/** How many times a source styles text to be cut, or kept from wrapping or from holding its width, by hand. */
export function handStyled(source: string) {
  const code = source.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/[^\n]*/g, '$1')
  const cuts = code.match(/(?<![\w-])(truncate|text-ellipsis|text-nowrap|whitespace-nowrap|break-all|wrap-anywhere|line-clamp-\w+)(?![\w-])|\[overflow-wrap:anywhere\]|\btextOverflow\b/g)?.length ?? 0
  // min-w-0 is how a layout box shrinks too; it's text's when the same class list says how text looks.
  const lists = code.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) ?? []
  const shrinks = lists.filter((list) => /(?<![\w-])min-w-0(?![\w-])/.test(list) && /(?<![\w-])(text-(?!left|right|center)[\w[-]+|font-\w+|wrap-break-word|tabular-nums|label-k)/.test(list)).length
  return cuts + shrinks
}

const root = import.meta.dirname
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [relative(root, path)] : []
  })

test('no file styles more text to fit by hand than before the rule, and the counts stay tight', () => {
  const now = Object.fromEntries(
    sources(root).flatMap((file) => {
      const count = PARTS.includes(file) ? 0 : handStyled(readFileSync(join(root, file), 'utf8'))
      return count ? [[file, count]] : []
    }),
  )
  expect(now).toEqual(GRANDFATHERED)
})

test('what counts: cutting classes anywhere, min-w-0 only on text, nothing in a comment', () => {
  expect(handStyled(`<span className="min-w-0 flex-1 truncate text-sm">`)).toBe(2)
  expect(handStyled(`<b className={\`whitespace-nowrap \${tone}\`}>`)).toBe(1)
  expect(handStyled(`<div className="flex min-w-0 items-center text-left">`)).toBe(0)
  expect(handStyled(`// never truncate it\n<TextRow><Text kind="name">{name}</Text></TextRow>`)).toBe(0)
})
