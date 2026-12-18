// @vitest-environment jsdom
/// <reference types="node" />
// Glass over the window blur (vibrancy) blurs and dims the app under a dialog, and tints the dialog. ⌘O and ⌘P are
// opened dozens of times a day and float with only their shadow in every theme, so they leave the app sharp and stay
// solid like a menu. The stylesheet's own selectors are run against the real popups here, so a change to either side
// that brings the blur back fails.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Dialog } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PaletteShell } from './search.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const VIBRANCY = `:root[data-glass='vibrancy'] `

/** The selector of every vibrancy rule that sets `property`, without the :root part (jsdom matches from the document). */
function selectorsSetting(property: RegExp) {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selector, body]) => selector!.trim().startsWith(VIBRANCY) && property.test(body!))
    .map(([, selector]) => selector!.trim().slice(VIBRANCY.length))
}

const blurs = selectorsSetting(/\bfilter: blur\(/)
const tints = selectorsSetting(/background-color: var\(--glass-dialog\)/)
const app = () => document.getElementById('root')!
const blurred = () => blurs.some((s) => [...document.querySelectorAll(s)].includes(app()))
const tinted = (el: Element) => tints.some((s) => el.matches(s))

let root: Root

beforeEach(() => {
  document.documentElement.setAttribute('data-glass', 'vibrancy')
  const host = document.body.appendChild(document.createElement('div'))
  host.id = 'root'
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  document.documentElement.removeAttribute('data-glass')
})

function show(children: React.ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig reducedMotion="always">{children}</MotionConfig>
      </LazyMotion>,
    ),
  )
}

const noop = () => {}

test('the stylesheet has a rule that blurs the app and one that tints a dialog', () => {
  expect(blurs.length).toBeGreaterThan(0)
  expect(tints.length).toBeGreaterThan(0)
})

test('another dialog still blurs the app behind it and is tinted', () => {
  show(
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined}>
          <Dialog.Title>New space</Dialog.Title>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>,
  )
  const dialog = document.querySelector('body > [role="dialog"]')!
  expect(dialog.getAttribute('data-state')).toBe('open')
  expect(blurred()).toBe(true)
  expect(tinted(dialog)).toBe(true)
})

test.each(['Search chats', 'Commands'])('%s leaves the app sharp and stays solid on Glass with the window blur', (title) => {
  show(
    <PaletteShell open close={noop} title={title} placeholder="Search" query="" setQuery={noop} onKeyDown={noop}>
      <li role="option" aria-selected>
        Website
      </li>
    </PaletteShell>,
  )
  const palette = document.querySelector('body > [role="dialog"]')!
  expect(palette.querySelector('[role="listbox"]')).not.toBeNull()
  expect(blurred()).toBe(false)
  expect(tinted(palette)).toBe(false)
  // Solid instead: the floating-layer fill (--glass-base) its shadow-overlay class takes.
  expect(palette.classList.contains('shadow-overlay')).toBe(true)
})
