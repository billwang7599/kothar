// @vitest-environment jsdom
// One renderer for every icon: Kothar's own as outlines at the size asked, filled when asked; an extension's own SVG
// (a data URL from the core) as a mask in the text's colour; nothing, or a panel's letter, for a name it doesn't draw.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ICONS } from '@kothar/core/shared'
import { ActionIcon } from './chat/message-actions.tsx'
import { Icon, PanelIcon } from './panel-icons.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const draw = (node: ReactNode) => act(() => root.render(node))

const ROCKET = 'data:image/svg+xml,' + encodeURIComponent('<svg viewBox="0 0 16 16"><path d="M8 2.5l3 6h-6z" fill="red"/></svg>')

it.each(ICONS)('draws %s as an outline in the text colour', (icon) => {
  draw(<Icon icon={icon} />)
  const svg = host.querySelector('svg')!
  expect(svg.getAttribute('stroke')).toBe('currentColor')
  expect(svg.getAttribute('width')).toBe('16')
  expect(svg.querySelector('path')!.getAttribute('d')).toBeTruthy()
})

it("draws an extension's own SVG as a mask filled with the text colour, at the size asked", () => {
  draw(<Icon icon={ROCKET} size={14} />)
  const own = host.querySelector<HTMLElement>('[data-icon="own"]')!
  // A box of its own, so it keeps its size inside text as well as in a flex row.
  expect(own.className).toContain('inline-block')
  expect(own.className).toContain('bg-current')
  expect(own.style.width).toBe('14px')
  expect(own.getAttribute('aria-hidden')).toBe('true')
  expect(host.querySelector('svg')).toBeNull()
})

it('fills a message action once marked, any built-in icon', () => {
  draw(<ActionIcon icon="eye" filled />)
  expect(host.querySelector('svg')!.getAttribute('fill')).toBe('currentColor')
  draw(<ActionIcon icon="gauge" />)
  expect(host.querySelector('svg')!.getAttribute('fill')).toBe('none')
})

it("shows a panel's letter for an icon it doesn't draw, and the own SVG when it's one", () => {
  draw(<PanelIcon icon="rocket" title="Launch" />)
  expect(host.textContent).toBe('L')
  draw(<PanelIcon icon={ROCKET} title="Launch" />)
  expect(host.textContent).toBe('')
  expect(host.querySelector('[data-icon="own"]')).not.toBeNull()
  draw(<Icon icon="rocket" />)
  expect(host.innerHTML).toBe('')
})
