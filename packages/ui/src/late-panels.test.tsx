// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LATE_FAILED_TEXT } from './late-failed.tsx'
import { LATE_RETRY_MS } from './late.ts'

// Extension panels (extension-viewer.tsx) and the changes line's diff view (chat/changes-line.tsx) load late. Each
// test imports them afresh, so their code isn't in yet, as at launch.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const inApp = (children: ReactNode) => <Tooltip.Provider>{children}</Tooltip.Provider>
const drawn: { root: ReturnType<typeof createRoot> }[] = []
const draw = (node: ReactNode) => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(inApp(node)))
  drawn.push({ root })
  return host
}
// Waits for the late file itself (a dynamic import), not a set time.
const until = async (check: () => boolean) => {
  await vi.waitFor(() => expect(check()).toBe(true))
  await act(async () => {})
}

beforeEach(() => vi.resetModules())
afterEach(() => {
  for (const { root } of drawn.splice(0)) act(() => root.unmount())
  vi.doUnmock('./extension-view.tsx')
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

test('a panel open at launch shows the viewer’s quiet loading box, never a blank, then its view once the code is in', async () => {
  const { ExtensionViewer } = await import('./extension-viewer.tsx')
  expect(ExtensionViewer.late.get()).toBeUndefined()
  const host = draw(<ExtensionViewer view={{ type: 'text', text: 'Ship the fix' }} act={() => {}} />)
  // The same box (and words for screen readers) the viewer itself shows while a view is on its way.
  const box = host.querySelector('[data-loading]')
  expect(box?.getAttribute('aria-busy')).toBe('true')
  expect(host.textContent).toBe('Loading…')
  await until(() => host.textContent === 'Ship the fix')
  expect(host.querySelector('[data-loading]')).toBeNull()
})

test("a panel's view drawn once the code is in draws at once, with no loading box first", async () => {
  const { ExtensionViewer } = await import('./extension-viewer.tsx')
  await ExtensionViewer.late.start()
  const host = draw(<ExtensionViewer view={{ type: 'text', text: 'Ship the fix' }} act={() => {}} />)
  expect(host.textContent).toBe('Ship the fix')
})

test('a panel whose code fails to load twice says so with Try again in its place, which loads it', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let fail = true
  vi.doMock('./extension-view.tsx', async (original) => {
    if (fail) throw new Error('Failed to fetch dynamically imported module')
    return original()
  })
  const { ExtensionViewer } = await import('./extension-viewer.tsx')
  vi.useFakeTimers()
  const host = draw(<ExtensionViewer view={{ type: 'text', text: 'Ship the fix' }} act={() => {}} />)
  // Each failed import takes as long as it takes, and only then starts or ends the wait: step past the wait until both failed.
  await vi.waitFor(async () => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(LATE_RETRY_MS)))
    expect(host.textContent).toContain(LATE_FAILED_TEXT)
  })
  const tryAgain = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')
  expect(tryAgain).toBeDefined()
  vi.useRealTimers()
  fail = false
  act(() => tryAgain!.click())
  await until(() => host.textContent === 'Ship the fix')
})

test("an open diff on the changes line shows the patch's own Loading… line until the diff view is in, then the diff", async () => {
  const { DiffView } = await import('./chat/changes-line.tsx')
  expect(DiffView.late.get()).toBeUndefined()
  const patch = ['--- a/a.ts', '+++ b/a.ts', '@@ -1 +1 @@', '-old', '+new'].join('\n')
  const host = draw(<DiffView node={{ type: 'diff', key: 'changes/test', text: patch }} act={() => {}} />)
  expect(host.textContent).toBe('Loading…')
  await until(() => host.textContent!.includes('new'))
  expect(host.textContent).not.toBe('Loading…')
})

test('an edit step’s diff in the transcript paints without the diff view: the painter is a file of its own', async () => {
  const source = readFileSync(join(import.meta.dirname, 'chat/edit-diff.tsx'), 'utf8')
  expect(source).toContain("from '../diff-paint.ts'")
  expect(source).not.toContain("from '../diff-view.tsx'")
})
