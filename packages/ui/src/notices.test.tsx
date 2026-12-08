// @vitest-environment jsdom
// One notice everywhere (banners.tsx): the top-of-pane Banner and the boxed Callout share each tone's fill, edge and
// dot, and the notices that used to paste their own classes now go through them, so amber has one strength.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Banner, Callout, NOTICE_TONES } from './banners.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

function draw(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => root.render(node))
  cleanups.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  return host.firstElementChild as HTMLElement
}

test('a Banner and a Callout of one tone share its fill and dot; only the Callout is boxed', () => {
  for (const tone of ['info', 'warning', 'error'] as const) {
    const banner = draw(<Banner tone={tone}>Words</Banner>).className.split(' ')
    const callout = draw(<Callout tone={tone}>Words</Callout>).className.split(' ')
    for (const c of [NOTICE_TONES[tone].fill, NOTICE_TONES[tone].text, 'before:bg-current']) {
      expect(banner).toContain(c)
      expect(callout).toContain(c)
    }
    expect(banner).toContain('border-b')
    expect(banner).not.toContain('rounded-lg')
    expect(callout).toContain('rounded-lg')
    expect(callout).toContain(NOTICE_TONES[tone].edge)
  }
})

test('amber is one shade: the warning tone is the shared warning fill', () => {
  expect(NOTICE_TONES.warning.fill).toBe('bg-warning-bg')
})

test('a notice is a status, an urgent one an alert, and its action sits after the words', () => {
  const quiet = draw(<Callout tone="info" action={<button>OK</button>}>Saved</Callout>)
  expect(quiet.getAttribute('role')).toBe('status')
  expect(quiet.lastElementChild!.textContent).toBe('OK')
  expect(draw(<Banner tone="error" urgent>Stopped</Banner>).getAttribute('role')).toBe('alert')
})

test('flush drops the box for a row edged above and below; dot={false} drops the dot', () => {
  const row = draw(<Callout tone="warning" flush dot={false} lead={<b>Warning</b>}>Unused</Callout>).className.split(' ')
  expect(row).toContain('border-y')
  expect(row).not.toContain('rounded-lg')
  expect(row).not.toContain('before:bg-current')
})

test('the notices built on it paste no notice classes of their own', () => {
  for (const file of ['update-notice.tsx', 'upgrade-notice.tsx', 'git-mode-notice.tsx', 'restart.tsx', 'markdown-editor.tsx', 'diff-view.tsx']) {
    const source = readFileSync(join(import.meta.dirname, file), 'utf8')
    expect(source, file).not.toMatch(/before:rounded-full|bg-warning-bg|bg-amber\/|border-amber\//)
  }
})
