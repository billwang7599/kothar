// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { lateView } from './late.ts'
import { SETTINGS_PAGES } from './settings.tsx'
import { SETTINGS_PAGE_LIST } from './settings/page-list.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const here = import.meta.dirname

/** Every file main.tsx reaches through static imports (type-only imports aside): what the window reads at launch. */
function launchFiles() {
  const seen = new Set<string>()
  const packages = new Set<string>()
  const walk = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    for (const match of Array.from(source.matchAll(/^(?:import|export)\s+(type\s+)?(?:[^'"]*?from\s+)?'([^']+)'/gm))) {
      const from = match[2]!
      if (match[1]) continue
      if (from.startsWith('.')) walk(resolve(dirname(file), from))
      else packages.add(from)
    }
  }
  walk(join(here, 'main.tsx'))
  return { files: [...seen].map((file) => file.slice(here.length + 1)), packages: [...packages] }
}

test('what the window reads at launch leaves out KaTeX, CodeMirror and the Settings pages', () => {
  const { files, packages } = launchFiles()
  expect(files).toContain('markdown.tsx')
  expect(files).toContain('markdown-editor.tsx')
  expect(files).toContain('settings-dialog.tsx')
  expect(files).not.toContain('markdown-editor-view.tsx')
  expect(files).not.toContain('settings.tsx')
  expect(packages.filter((name) => /^(katex|rehype-katex|@codemirror\/|@lezer\/markdown)/.test(name))).toEqual([])
})

test('what the window reads at launch leaves out the syntax colouring (highlight.ts and its Lezer parsers)', () => {
  const { files, packages } = launchFiles()
  expect(files).toContain('code-colours.ts')
  expect(files).toContain('extension-view.tsx')
  expect(files).toContain('diff-view.tsx')
  expect(files).not.toContain('highlight.ts')
  // The second set (shell, diff, Rust…) comes later still, only when a block in one of them needs it.
  expect(files).not.toContain('highlight-more.ts')
  expect(files).not.toContain('highlight-stream.ts')
  expect(packages.filter((name) => name.startsWith('@lezer/') || name.startsWith('@codemirror/'))).toEqual([])
})

test("the window's list of Settings pages is Settings' own", () => {
  expect(SETTINGS_PAGE_LIST).toEqual(SETTINGS_PAGES)
})

test('a late view draws its fallback, then the view once its code is in; a closed one waits rather than loading', async () => {
  let loads = 0
  let arrive: (view: (props: { open: boolean; name: string }) => string) => void = () => {}
  const View = lateView<{ open: boolean; name: string }>(
    () => {
      loads++
      return new Promise((done) => (arrive = done))
    },
    { fallback: ({ name }) => `waiting for ${name}`, needed: ({ open }) => open },
  )
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(<View open={false} name="settings" />))
  expect(host.textContent).toBe('waiting for settings')
  expect(loads).toBe(0)
  act(() => root.render(<View open name="settings" />))
  expect(loads).toBe(1)
  await act(async () => arrive(({ name }) => `drawn: ${name}`))
  expect(host.textContent).toBe('drawn: settings')
  act(() => root.render(<View open={false} name="again" />))
  expect(host.textContent).toBe('drawn: again')
  expect(loads).toBe(1)
  act(() => root.unmount())
})
