import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// Vitest loads CSS imports as empty strings, so the stylesheet is read from disk.
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

/** Every declaration of the rules whose selector is exactly `selector`, later rules winning. */
function rule(selector: string, from = css): Record<string, string> {
  const out: Record<string, string> = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const match of from.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))) {
    for (const line of match[1]!.split(';')) {
      const at = line.indexOf(':')
      if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim()
    }
  }
  return out
}

// DESIGN.md → Documents and Markdown in panes.
test('Markdown headings sit one or two steps above the text: h1 16/700, h2 14/700, h3 and h4 13/600', () => {
  expect(rule('.markdown h1')).toMatchObject({ 'font-size': 'var(--text-title)', 'font-weight': 'var(--weight-bold)', margin: '24px 0 8px' })
  expect(rule('.markdown h2')).toMatchObject({ 'font-size': 'var(--text-lead)', 'font-weight': 'var(--weight-bold)', margin: '20px 0 8px' })
  expect(rule('.markdown h3')).toMatchObject({ 'font-size': 'var(--text-ui)', 'font-weight': 'var(--weight-semibold)', margin: '16px 0 4px' })
  expect(rule('.markdown :is(h4, h5, h6)')).toMatchObject({ 'font-size': 'var(--text-ui)', color: 'var(--muted)', margin: '12px 0 4px' })
  expect(rule('.markdown :is(h1, h2, h3, h4, h5, h6)')).toMatchObject({ 'line-height': '1.25', 'font-stretch': '100%', 'text-wrap': 'balance' })
})

test('nothing in rendered Markdown is display type: no 800 weight, no wider letters, no one-off sizes', () => {
  const markdown = [...css.matchAll(/\.markdown[^{]*\{[^}]*\}/g)].map((m) => m[0]).join('\n')
  expect(markdown).not.toContain('--weight-heavy')
  expect(markdown).not.toMatch(/font-stretch:\s*10[1-9]/)
  expect(markdown).not.toMatch(/calc\((19|12\.5)px/)
})

test('Markdown spacing comes from the 4 px scale: 12 under a block, 4 between list items, code padded 8 / 12', () => {
  expect(rule('.markdown :where(p, ul, ol, .code-block, blockquote, table)').margin).toBe('0 0 12px')
  expect(rule('.markdown li + li')['margin-top']).toBe('4px')
  expect(rule('.markdown pre')).toMatchObject({ padding: '8px 12px', 'font-size': 'var(--text-sm)' })
})

test('a long word wraps instead of pushing the pane sideways, and ordinary words never break mid-word', () => {
  expect(rule('.markdown')['overflow-wrap']).toBe('break-word')
  expect(rule('.markdown')['word-break']).toBeUndefined()
})

test('in a pane or popup a document stops at a reading width; the chat column is not capped', () => {
  expect(rule('.pane-content .markdown')['max-width']).toBe('68ch')
  // The dock draws its content with the popup's PaneView.
  expect(source('./extension-dock.tsx')).toContain('<PaneView ')
  expect(source('./extension-popups.tsx')).toMatch(/className="pane-content /)
  expect(source('./chat/parts.tsx')).not.toContain('pane-content')
})

test('a note being edited uses the same heading sizes as the note rendered', () => {
  // The editor's styles load with the editor (markdown-editor.css), not at launch.
  const editor = source('./markdown-editor.css')
  expect(source('./markdown-editor-view.tsx')).toContain("import './markdown-editor.css'")
  expect(css).not.toContain('.markdown-editor')
  expect(rule('.markdown-editor .cm-md-h1', editor)['font-size']).toBe('var(--text-title)')
  expect(rule('.markdown-editor .cm-md-h2', editor)['font-size']).toBe('var(--text-lead)')
  expect(rule('.markdown-editor .cm-md-h3', editor)['font-size']).toBe('var(--text-ui)')
})

test('reading text is 13, as macOS Body, and the Appearance size still scales it', () => {
  expect(css).toContain('--text-body: calc(13px * var(--text-scale));')
  expect(css).toContain('--text-lead: calc(14px * var(--text-scale));')
  expect(source('./chat/parts.tsx')).toMatch(/ASSISTANT = '[^']*text-body leading-\[1\.6\]/)
})

test("a table's heads are the agent's words: sans semibold in their own case, never mono capitals", () => {
  const th = rule('.markdown th')
  expect(th['font-weight']).toBe('var(--weight-semibold)')
  expect(th['text-transform']).toBeUndefined()
  expect(th['letter-spacing']).toBeUndefined()
  expect(JSON.stringify(th)).not.toContain('--mono')
})

// A table of many columns squeezed each to one word a line, though it can scroll sideways in its own box.
test("a table's columns stay readable: short values on one line, other text a dozen letters or more", () => {
  expect(rule('.markdown :is(th, td)')['min-width']).toBe('12ch')
  expect(rule(".markdown [data-cell='short']")).toEqual({ 'min-width': '4em', 'white-space': 'nowrap' })
  expect(rule(".markdown [data-cell='long']")['min-width']).toBe('20ch')
})
