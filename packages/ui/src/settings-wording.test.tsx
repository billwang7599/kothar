// @vitest-environment jsdom
// Settings lines that once said the wrong thing (0.6 audit): a switch's line says what it does, never its Off state;
// no leftover fragments; tooltips stay short; the › on folds isn't read out by screen readers.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { Chevron } from './controls.tsx'
import { NOT_SANDBOXED_HINT } from './chat/header.tsx'
import { START_HINT } from './settings/workers.tsx'
import { ICONS_HINT, STEPS_HINT } from './settings/appearance.tsx'
import { COMMUNITY_HINT, MARKETPLACE_SWITCH_HINT } from './settings/marketplace-page.tsx'
import { takenBy } from './settings/shortcuts.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test('switch rows say what the switch does, never what Off means', () => {
  for (const hint of [START_HINT, COMMUNITY_HINT, MARKETPLACE_SWITCH_HINT]) {
    expect(hint).not.toMatch(/^(On|Off)\b/)
  }
  expect(START_HINT).toMatch(/subagent/)
})

test('the steps line is one plain sentence, with no leftover fragment', () => {
  expect(STEPS_HINT).not.toMatch(/^Instead of/)
  expect(STEPS_HINT.split(/\.\s/)).toHaveLength(1)
  expect(STEPS_HINT.endsWith('.')).toBe(true)
  // Folded steps say what they did now, not "N steps".
  expect(STEPS_HINT).not.toMatch(/N steps/)
})

test('Icons never mentions a right-click', () => {
  expect(ICONS_HINT).not.toMatch(/right-click/i)
})

test('the Not sandboxed tooltip is short and reads as plain sentences', () => {
  expect(NOT_SANDBOXED_HINT.length).toBeLessThanOrEqual(130)
  expect(NOT_SANDBOXED_HINT).not.toMatch(/asking first, on/)
})

test('a shortcut conflict asks a plain question', () => {
  expect(takenBy('Mod+Shift+O', ['New space from folder'])).toMatch(/ is used by New space from folder\. Use it here instead\?$/)
})

test('a fold’s › is hidden from screen readers, so a heading reads “Advanced”, not “greater than Advanced”', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  act(() => root.render(<Chevron />))
  expect(host.firstElementChild!.getAttribute('aria-hidden')).toBe('true')
  act(() => root.unmount())
  host.remove()
})
