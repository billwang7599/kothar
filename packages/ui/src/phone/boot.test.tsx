// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'

// The quiet line a phone sees while the app's code is still on its way (index.html #boot): drawn by the page alone.
const html = readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8')
const page = new DOMParser().parseFromString(html, 'text/html')
const body = page.body.innerHTML
// The page's own little script (not the app's module), run as the browser would at that address.
const inline = [...page.querySelectorAll('body script:not([src])')].map((s) => s.textContent ?? '').join('\n')
const open = (protocol: string) => {
  document.body.innerHTML = body
  new Function('location', 'document', inline)({ protocol }, document)
  return document.getElementById('boot')!
}

it('shows the loading line only on a phone page (https), never in the desktop window or npm run dev', () => {
  expect(open('https:').hidden).toBe(false)
  expect(open('https:').textContent).toBe('Opening Kothar…')
  expect(open('https:').getAttribute('role')).toBe('status')
  expect(open('http:').hidden).toBe(true)
})

it('stays out of sight for the first half second, in light and dark, and needs none of the app', () => {
  const css = [...page.querySelectorAll('head style')].map((s) => s.textContent ?? '').join('\n')
  // Fades in after 500 ms, as the app's loading dots do, so a fast load never shows it; Reduce Motion skips the fade.
  expect(css).toMatch(/#boot \{[^}]*animation: boot-in 150ms [^;]* 500ms both;/)
  expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*#boot \{\s*animation-duration: 0s;/)
  // Its own colours: the default theme's, light and then dark, since the app's styles and scheme aren't in yet.
  expect(css).toMatch(/#boot \{[^}]*color: #4a4f5c;[^}]*background: #f4f3ee;/)
  expect(css).toMatch(/prefers-color-scheme: dark\) \{\s*#boot \{\s*color: #a9a8a2;\s*background: #0e1016;/)
})

it("is replaced by the first thing React draws (the pairing screen or the app)", async () => {
  open('https:')
  const root = createRoot(document.getElementById('root')!)
  await act(async () => root.render(<form aria-label="Pair" />))
  expect(document.getElementById('boot')).toBeNull()
  expect(document.getElementById('root')!.children).toHaveLength(1)
  root.unmount()
})
