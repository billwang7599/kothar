import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
const chat = readFileSync(new URL('../chat.tsx', import.meta.url), 'utf8')
const header = readFileSync(new URL('./header.tsx', import.meta.url), 'utf8')

/** The declarations of the rule for `selector` inside the scroll-timeline @supports block. */
function inSupports(selector: string): string {
  const block = css.match(/@supports \(animation-timeline: scroll\(\)\) \{([\s\S]*?)\n\}/)?.[1]
  if (!block) throw new Error('no scroll-timeline block')
  const escaped = selector.replace(/[[\]-]/g, '\\$&')
  const body = block.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1]
  if (body === undefined) throw new Error(`no rule for ${selector}`)
  return body
}

test("the header's rule is clear at the top of the transcript and fades in as it scrolls (t3ref #8)", () => {
  const rule = inSupports('[data-chat-header]')
  expect(rule).toContain('border-bottom-color: transparent')
  expect(rule).toContain('animation-timeline: --transcript')
  expect(rule).toMatch(/animation-range: 0 \d+px/)
  expect(css).toMatch(/@keyframes header-rule \{\s*to \{\s*border-bottom-color: var\(--border\)/)
  // The scroller names the timeline, and the pane holding both shares it with the header.
  expect(inSupports('[data-transcript-scroller]')).toContain('scroll-timeline: --transcript block')
  expect(inSupports('[data-chat-pane]')).toContain('timeline-scope: --transcript')
})

test('the attributes the rule hangs on are where it expects them', () => {
  expect(header).toContain('data-chat-header')
  expect(header).toMatch(/<header className="[^"]*border-b/)
  const pane = chat.indexOf('data-chat-pane')
  const head = chat.indexOf('<ChatHeader', pane)
  const scroller = chat.indexOf('data-transcript-scroller', head)
  expect(pane).toBeGreaterThan(-1)
  expect(head).toBeGreaterThan(pane)
  expect(scroller).toBeGreaterThan(head)
})
