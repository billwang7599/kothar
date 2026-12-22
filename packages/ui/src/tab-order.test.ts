// Tab follows the window from left to right: the sidebar's rows, its resize handle on its right edge, then the chat
// (header, messages, composer, right panel). It comes from the DOM order in main.tsx, never from tabIndex values.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const shell = readFileSync(new URL('./main.tsx', import.meta.url), 'utf8')

function at(needle: string) {
  const index = shell.indexOf(needle)
  expect(index, needle).toBeGreaterThan(-1)
  return index
}

it("puts the sidebar's resize handle after its rows, so Tab reaches the handle last, just before the chat", () => {
  const sidebar = at('<SidePanel key="sidebar" side="left"')
  const rows = at('<Sidebar\n')
  const handle = at('<ResizeHandle panel="sidebar" />')
  const chat = at('<OpenChat\n')
  expect(sidebar).toBeLessThan(rows)
  expect(rows).toBeLessThan(handle)
  expect(handle).toBeLessThan(chat)
})

it('orders focus by the DOM, not by positive tabIndex values', () => {
  expect(shell).not.toMatch(/tabIndex=\{?["']?[1-9]/)
})
