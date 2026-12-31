import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// What keeps code the window doesn't need at launch out of its launch files (bench/perf → bundle).

const here = new URL('.', import.meta.url)
const sources = (readdirSync(here, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))

test("no window code uses Motion's animate(): it brings ~18 kB of timeline code into the launch code", () => {
  const using = sources.filter((f) => /import \{[^}]*\banimate\b[^}]*\} from 'motion\/react'/.test(readFileSync(new URL(f, here), 'utf8')))
  expect(using).toEqual([])
  // A one-off spring is the browser's own animation, on the same curve (springCss).
  expect(readFileSync(new URL('chat/note-view.tsx', here), 'utf8')).toContain('springCss(SPRING.layout)')
})

test("the settings search index stays out of launch code: only Settings’ own pages (late) import it, and the palette loads it late", () => {
  const importing = sources.filter((f) => /from '(\.\.?\/)+(settings\/)?search-index\.ts'/.test(readFileSync(new URL(f, here), 'utf8')))
  // The Permissions page reads which switches show; it loads with Settings.
  expect(importing.sort()).toEqual(['settings.tsx', 'settings/profiles.tsx'])
  const profiles = sources.filter((f) => /from '(\.\.?\/)+(settings\/)?profiles\.tsx'/.test(readFileSync(new URL(f, here), 'utf8')))
  expect(profiles).toEqual(['settings/work-folder.tsx'])
  expect(readFileSync(new URL('main.tsx', here), 'utf8')).toContain("late(() => import('./settings/search-index.ts'), { idle: true })")
  // What launch code reads from settings/search.ts is anchors and places, not the index's words or what it imports.
  expect(readFileSync(new URL('settings/search.ts', here), 'utf8')).not.toMatch(/from '\.\.\/(ssh-hosts|context-parts|shortcuts)\.tsx?'/)
})

test('Settings → Shortcuts loads with Settings: launch code reads only the Keys hint from shortcuts-page.tsx', () => {
  const page = readFileSync(new URL('shortcuts-page.tsx', here), 'utf8')
  expect(page).toContain('export function Keys(')
  expect(page).not.toContain('ShortcutsPage')
  const importing = sources.filter((f) => /from '(\.\.?\/)+settings\/shortcuts\.tsx'|from '\.\/shortcuts\.tsx'/.test(readFileSync(new URL(f, here), 'utf8')))
  expect(importing).toEqual(['settings.tsx'])
})

test('main.tsx hands on tool costs and folder-copy answers through small stores, not the Settings views that show them', () => {
  const main = readFileSync(new URL('main.tsx', here), 'utf8')
  expect(main).toContain("from './settings/tool-cost-store.ts'")
  expect(main).toContain("from './folder-copies-store.ts'")
  expect(main).not.toMatch(/from '\.\/(settings\/tool-cost|folder-copies)\.tsx'/)
})

test("the icicle chart loads late: no window code imports extension-icicle.tsx's code statically", () => {
  const importing = sources.filter((f) => /^import \{[^}]*\} from '(\.\.?\/)+extension-icicle\.tsx'/m.test(readFileSync(new URL(f, here), 'utf8')))
  expect(importing).toEqual([])
  expect(readFileSync(new URL('extension-viewer.tsx', here), 'utf8')).toContain("import('./extension-icicle.tsx')")
})

test('Search (⌘O) and the command palette load late: no window code imports search.tsx or command-palette.tsx for its code', () => {
  const late = ['search.tsx', 'command-palette.tsx']
  const importing = sources.filter((f) => {
    if (late.includes(f)) return false
    const text = readFileSync(new URL(f, here), 'utf8')
    return late.some((name) => new RegExp(`^import (?!type )[^']*from '(\\.\\.?/)+${name.replace('.', '\\.')}'`, 'm').test(text))
  })
  expect(importing).toEqual([])
  // command-palette.tsx itself reads search.tsx's shell, which is fine: both are late.
  expect(readFileSync(new URL('palette-views.tsx', here), 'utf8')).toContain("import('./search.tsx')")
  expect(readFileSync(new URL('palette-views.tsx', here), 'utf8')).toContain("import('./command-palette.tsx')")
})

// Views that show only now and then, each late behind a small file of its own: who may import the view's code itself.
const LATE_VIEWS = [
  { code: 'chat/tool-frame.tsx', late: 'chat/tool-frame-late.tsx', by: [] },
  { code: 'inbox-list.tsx', late: 'inbox-view.tsx', by: [] },
  // Settings → Marketplace, late itself, shows it too.
  { code: 'moved-out-notice.tsx', late: 'moved-out-late.tsx', by: ['settings/marketplace-page.tsx'] },
  // The page frame: an MCP app's and an extension panel's, both late.
  { code: 'html-frame.tsx', late: 'extension-viewer.tsx', by: ['chat/tool-frame.tsx', 'extension-view.tsx'] },
]

test.each(LATE_VIEWS)('$code loads late', ({ code, late, by }) => {
  const name = code.split('/').at(-1)!.replaceAll('.', '\\.')
  const importing = sources.filter((f) => new RegExp(`^import (?!type )[^']* from '(\\.\\.?/)+([\\w-]+/)?${name}'`, 'm').test(readFileSync(new URL(f, here), 'utf8')))
  expect(importing.sort()).toEqual(by)
  expect(readFileSync(new URL(late, here), 'utf8')).toContain('lateView<')
})
