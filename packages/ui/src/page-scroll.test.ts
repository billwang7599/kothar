import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MIN_WINDOW_PX } from './layout.ts'

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const shell = readFileSync(new URL('./main.tsx', import.meta.url), 'utf8')
const desktop = readFileSync(new URL('../../desktop/src/main.ts', import.meta.url), 'utf8')

/** The declarations of the first rule whose whole selector is `selector` on its own line, as a property map. */
function rule(selector: string): Record<string, string> {
  const escaped = selector.replace(/[#.]/g, '\\$&')
  const body = css.match(new RegExp(`^[ \\t]*${escaped}\\s*\\{([^}]*)\\}`, 'm'))?.[1]
  if (body === undefined) throw new Error(`no rule for ${selector}`)
  return Object.fromEntries(
    body
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(';')
      .map((d) => d.split(':').map((s) => s.trim()))
      .filter(([k, v]) => k && v),
  )
}

describe('the page never scrolls', () => {
  it('pins #root to the window and clips it, so nothing can scroll the document', () => {
    expect(rule('#root')).toMatchObject({ position: 'fixed', inset: '0', overflow: 'clip' })
    expect(rule('html,\\s*body')).toMatchObject({ overflow: 'hidden', 'overscroll-behavior': 'none' })
  })

  it('sizes the app shell to the window, with no minimum height that could push the page taller', () => {
    const shellLine = shell.match(/className="relative isolate flex [^"]*"\s*\n\s*style=\{([^}]*\})\}/)
    expect(shellLine?.[0]).toContain('h-full')
    expect(shellLine?.[0]).not.toContain('h-screen')
    expect(shellLine?.[1]).not.toContain('minHeight')
  })

  it("keeps the desktop window's minimum size the same as the UI's", () => {
    expect(desktop).toContain(`minWidth: ${MIN_WINDOW_PX.width},`)
    expect(desktop).toContain(`minHeight: ${MIN_WINDOW_PX.height},`)
    expect(desktop).toContain('useContentSize: true')
  })
})
