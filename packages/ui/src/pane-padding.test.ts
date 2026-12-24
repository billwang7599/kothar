import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

// DESIGN.md → Padding and Narrow widths: a pane's content lines up with its header's title, 16 at the sides, 12 when
// the pane is under 360 px, and never less, so text never touches an edge.
for (const file of ['./extension-dock.tsx', './extension-popups.tsx']) {
  test(`${file}: content padded as the header is, 16 and 12 when narrow`, () => {
    const text = source(file)
    // The dock draws its content with the popup's PaneView (extension-popups.tsx).
    const drawn = text.includes('<PaneView ') ? source('./extension-popups.tsx') : text
    const content = drawn.match(/className="pane-content ([^"]*)"/)?.[1] ?? ''
    expect(content.split(' ')).toEqual(expect.arrayContaining(['p-16', '@max-[360px]:p-12']))
    expect(content).not.toMatch(/(^| )p[xl]?-(0|2|4|6|8)( |$)/)
    // Its header's title starts at the same edge, at both widths.
    // (the header's classes are shared from shared-classes.ts, kept once for launch JS's size)
    expect(text).toContain('className={PANEL_HEAD}')
    expect(source('./shared-classes.ts')).toMatch(/PANEL_HEAD = `[^`\n]*border-b pr-8 pl-16 @max-\[360px\]:pl-12`/)
    // The pane is the container the widths are measured on.
    expect(text).toContain('@container')
  })
}
