import { expect, test } from 'vitest'
import { FRAME_KIT, FRAME_LIBRARIES as SERVED } from './frame-libraries.ts'
import { FRAME_LIBRARIES as ALLOWED } from './src/html-frame.tsx'

// The frame's policy allows what the build serves, no more and no less.
test('the libraries the frame allows are the ones Kothar builds and serves', () => {
  expect([...ALLOWED]).toEqual([...SERVED])
})

test('each library builds offline into one script', async () => {
  const { frameLibrary } = await import('./frame-libraries.ts')
  const react = await frameLibrary('react')
  expect(react).toContain('text/jsx')
  expect(react).not.toMatch(/\bimport\s*\(|\brequire\("react"\)/)
  expect(await frameLibrary('mermaid')).toContain('securityLevel')
  expect((await frameLibrary('tailwind')).length).toBeGreaterThan(10_000)
}, 60_000)

test('each React add-on builds into one script that shares the runtime’s React and defines its module', async () => {
  const { frameAddon } = await import('./frame-libraries.ts')
  for (const name of ['recharts', 'lucide-react'] as const) {
    const code = await frameAddon(name)
    expect(code).toMatch(/__kothar\.require\(.react.\)/)
    expect(code).toContain('__kothar.define(')
    expect(code).not.toMatch(/\bimport\s*\(/)
    expect(code).not.toContain('react.production')
  }
}, 120_000)

test("the page kit builds offline into one script, with Kothar's fonts written in as data: URLs", async () => {
  const { frameKit, frameFonts } = await import('./frame-libraries.ts')
  expect(FRAME_KIT).toBe('kothar')
  const fonts = frameFonts()
  // Archivo and Plex Mono's three weights, then Inter and Atkinson Hyperlegible Next where they're installed.
  expect(fonts.match(/@font-face/g)!.length).toBeGreaterThanOrEqual(4)
  expect(fonts).toContain("font-family: 'Archivo Variable'")
  expect(fonts).toContain("font-family: 'IBM Plex Mono'")
  for (const weight of ['400', '500', '600']) expect(fonts).toContain(`font-weight: ${weight}`)
  // Nothing a sandboxed page couldn't load: only data: URLs.
  expect([...fonts.matchAll(/url\(([^)]*)\)/g)].every(([, url]) => url!.startsWith('data:font/woff2;base64,'))).toBe(true)
  const kit = await frameKit()
  expect(kit).toContain('kothar-tokens')
  expect(kit).toContain('@layer kothar')
  expect(kit).toContain('data:font/woff2;base64,')
  expect(kit).not.toMatch(/\bimport\s*\(|\brequire\(/)
  // The React runtime gives pages the kit's components as 'kothar'.
  const { frameLibrary } = await import('./frame-libraries.ts')
  expect(await frameLibrary('react')).toContain('k-switch')
}, 60_000)
