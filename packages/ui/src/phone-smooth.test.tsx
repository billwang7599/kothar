// @vitest-environment jsdom
// What keeps a phone's frames short (DESIGN.md → Touch): the spaces list is drawn before it's asked for. A phone from
// the first import on (BY_FINGER is read once, as layout.ts loads).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, m, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.hoisted(() => {
  const matchMedia = (query: string) => ({ matches: /pointer: coarse|hover: none/.test(query), media: query, addEventListener() {}, removeEventListener() {} })
  Object.assign(globalThis, { matchMedia, IS_REACT_ACT_ENVIRONMENT: true })
})

const { KeptSheet, useCollapse } = await import('./controls.tsx')

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const render = (node: React.ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

test('the list is drawn while it is away, out of reach, and is the same one each time it opens', async () => {
  const draw = (open: boolean, name = 'Invoices') =>
    render(
      <>
        <button>Spaces</button>
        <KeptSheet side="left" open={open}>
          <button>{name}</button>
        </KeptSheet>
      </>,
    )
  draw(false)
  const row = () => [...container.querySelectorAll('button')].at(-1)!
  const first = row()
  expect(first.textContent).toBe('Invoices')
  expect(container.querySelector('[data-sheet], [role="dialog"]')).toBeNull()
  expect(first.closest('.hidden')).not.toBeNull()

  const opener = container.querySelector('button')!
  opener.focus()
  draw(true)
  expect(container.querySelector('[data-sheet]')!.getAttribute('data-state')).toBe('open')
  expect(row()).toBe(first)
  expect(document.activeElement).toBe(first)
  expect(opener.hasAttribute('inert')).toBe(true)

  draw(false)
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(container.querySelector('[data-sheet]')).toBeNull()
  })
  expect(document.activeElement).toBe(opener)
  expect(opener.hasAttribute('inert')).toBe(false)
  draw(false, 'Recipes')
  expect(row()).toBe(first)
  expect(first.textContent).toBe('Recipes')
})

test('its rows don’t clip again each time it opens, which cut the edge off their ⋯', async () => {
  const Row = () => <m.div {...useCollapse(false)} data-row />
  const draw = (open: boolean) =>
    render(
      <KeptSheet side="left" open={open}>
        <Row />
      </KeptSheet>,
    )
  draw(false)
  const row = container.querySelector<HTMLElement>('[data-row]')!
  const styles: (string | null)[] = []
  const seen = new MutationObserver((changes) => styles.push(...changes.map((c) => c.oldValue)))
  seen.observe(row, { attributes: true, attributeFilter: ['style'], attributeOldValue: true })
  for (const open of [true, false, true]) {
    draw(open)
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(!!container.querySelector('[data-sheet]')).toBe(open)
    })
  }
  seen.disconnect()
  expect([...styles, row.getAttribute('style')].filter((s) => s?.includes('hidden'))).toEqual([])
  expect(row.style.overflow).toBe('visible')
})
