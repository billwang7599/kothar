// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { LATE_FAILED_TEXT } from './late-failed.tsx'
import { LATE_RETRY_MS, lateView } from './late.ts'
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
  expect(files).toContain('diff-paint.ts')
  expect(files).not.toContain('highlight.ts')
  // The second set (shell, diff, Rust…) comes later still, only when a block in one of them needs it.
  expect(files).not.toContain('highlight-more.ts')
  expect(files).not.toContain('highlight-stream.ts')
  expect(packages.filter((name) => name.startsWith('@lezer/') || name.startsWith('@codemirror/'))).toEqual([])
})

test('what the window reads at launch leaves out extension panels and the diff view: they load late', () => {
  const { files } = launchFiles()
  expect(files).toContain('extension-viewer.tsx')
  expect(files).toContain('extension-links.ts')
  expect(files).not.toContain('extension-view.tsx')
  expect(files).not.toContain('diff-view.tsx')
})

test("what the window reads at launch leaves out the new space dialog: it loads late, with Import's code", () => {
  const { files } = launchFiles()
  expect(files).not.toContain('name-dialog.tsx')
  expect(files).not.toContain('import-projects.tsx')
  expect(readFileSync(join(here, 'main.tsx'), 'utf8')).toContain("import('./import-projects.tsx').then(({ NameDialog }) => NameDialog)")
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

// As in the window (main.tsx), so the failure's Try again can carry its tooltip.
const inApp = (children: ReactNode) => <Tooltip.Provider>{children}</Tooltip.Provider>
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))

describe('a late view whose code fails to load', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  // Loads that fail for the first `fails` calls, then give a view drawing its name.
  const flaky = (fails: number) => {
    const calls = { n: 0 }
    const load = () => (++calls.n <= fails ? Promise.reject(new Error('Failed to fetch dynamically imported module')) : Promise.resolve(({ name }: { name: string }) => `drawn: ${name}`))
    return { calls, load }
  }

  test('a load that fails once is tried again by itself after a short wait, and the view draws', async () => {
    const { calls, load } = flaky(1)
    const View = lateView<{ open: boolean; name: string }>(load, { needed: ({ open }) => open })
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(inApp(<View open name="settings" />)))
    await settle()
    expect(calls.n).toBe(1)
    expect(host.textContent).toBe('')
    await act(async () => void (await vi.advanceTimersByTimeAsync(LATE_RETRY_MS)))
    expect(calls.n).toBe(2)
    expect(host.textContent).toBe('drawn: settings')
    act(() => root.unmount())
  })

  test('a dialog whose code fails twice shows a sheet with Try again, which loads it; Close closes the dialog', async () => {
    const { calls, load } = flaky(2)
    let closes = 0
    const close = () => closes++
    const View = lateView<{ open: boolean; name: string; close: () => void }>(load, { needed: ({ open }) => open })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(inApp(<View open name="settings" close={close} />)))
    await settle()
    await act(async () => void (await vi.advanceTimersByTimeAsync(LATE_RETRY_MS)))
    expect(calls.n).toBe(2)
    const sheet = document.querySelector('[data-late-failed]')
    expect(sheet?.textContent).toContain(LATE_FAILED_TEXT)
    // Close leaves through the dialog's own close, and forgets the failure, so opening again starts afresh.
    act(() => (Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Close') as HTMLButtonElement).click())
    expect(closes).toBe(1)
    act(() => root.render(inApp(<View open={false} name="settings" close={close} />)))
    expect(document.querySelector('[data-late-failed]')).toBeNull()
    act(() => root.render(inApp(<View open name="settings" close={close} />)))
    await settle()
    expect(calls.n).toBe(3)
    expect(host.textContent).toBe('drawn: settings')
    act(() => root.unmount())
  })

  test('Try again loads the code again, keeping the notice (as trying) until it arrives', async () => {
    const { calls, load } = flaky(2)
    const View = lateView<{ name: string }>(load, { fallback: () => 'waiting' })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(inApp(<View name="folders" />)))
    await settle()
    await act(async () => void (await vi.advanceTimersByTimeAsync(LATE_RETRY_MS)))
    // A view with a place of its own says so there, not in a sheet.
    expect(host.querySelector('[data-late-failed] [role="alert"]')?.textContent).toContain(LATE_FAILED_TEXT)
    // Drawing again doesn't load again by itself: only Try again does.
    act(() => root.render(inApp(<View name="folders" />)))
    await settle()
    expect(calls.n).toBe(2)
    const button = host.querySelector('button')!
    expect(button.textContent).toBe('Try again')
    act(() => button.click())
    expect(host.querySelector('button')?.textContent).toBe('Trying…')
    await settle()
    expect(calls.n).toBe(3)
    expect(host.textContent).toBe('drawn: folders')
    act(() => root.unmount())
  })

  test('a fetch ahead of need (the idle one) that fails never shows a failure; opening tries again', async () => {
    const { calls, load } = flaky(2)
    const View = lateView<{ open: boolean; name: string }>(load, { needed: ({ open }) => open })
    await act(async () => {
      const done = View.late.start(true).catch(() => 'failed')
      await vi.advanceTimersByTimeAsync(LATE_RETRY_MS)
      expect(await done).toBe('failed')
    })
    expect(View.late.state().failed).toBe(false)
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(inApp(<View open name="settings" />)))
    await settle()
    expect(calls.n).toBe(3)
    expect(host.textContent).toBe('drawn: settings')
    act(() => root.unmount())
  })
})
