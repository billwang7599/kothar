import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'

/** Kept usable while a sheet is open: the backdrop that closes it, and live regions such as the toasts. */
const KEEP = '[data-sheet-keep], [aria-live]'
/** Layers that take Esc for themselves before a sheet does. A tooltip isn't one: Esc closes the sheet under it. */
export const LAYERS = '[role="listbox"], [role="menu"], [role="alertdialog"], [role="dialog"][data-state="open"]:not([data-sheet])'

const open: HTMLElement[] = []
const openers = new WeakMap<HTMLElement, HTMLElement | null>()
let inerted: HTMLElement[] = []

/** Makes everything in the app but the newest open sheet inert. Portals (children of body) are left alone. */
function syncInert() {
  for (const el of inerted) el.removeAttribute('inert')
  inerted = []
  const sheet = open.at(-1)
  if (!sheet) return
  for (let node = sheet; node.parentElement && node.parentElement !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.hasAttribute('inert') || sibling.matches(KEEP)) continue
      sibling.setAttribute('inert', '')
      inerted.push(sibling)
    }
  }
}

/** What had focus before a sheet opened; a sheet opened from another sheet inherits that one's opener. */
function currentOpener(): HTMLElement | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) return null
  const from = active.closest<HTMLElement>('[data-sheet]')
  return from ? (openers.get(from) ?? null) : active
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'

/**
 * A sidebar shown over the chat in a narrow window, as a modal sheet: while `active`, focus moves into it (its open
 * tab, else its first control), the rest of the app is inert, and on close focus goes back to whatever opened it.
 */
export function useSheet(ref: RefObject<HTMLElement | null>, active: boolean) {
  const [opener, setOpener] = useState(currentOpener)
  // A sheet kept while it's closed (KeptSheet) is opened from somewhere new each time.
  const [was, setWas] = useState(active)
  if (was !== active) {
    setWas(active)
    if (active) setOpener(currentOpener())
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !active) return
    openers.set(el, opener)
    open.push(el)
    syncInert()
    if (!el.contains(document.activeElement)) {
      const target = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? el.querySelector<HTMLElement>(FOCUSABLE)
      target?.focus({ preventScroll: true })
    }
    return () => {
      open.splice(open.indexOf(el), 1)
      syncInert()
      // After the commit, since React puts focus back on what had it before committing.
      queueMicrotask(() => {
        const now = document.activeElement
        const lost = !now || now === document.body || el.contains(now)
        if (lost && opener?.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true })
      })
    }
  }, [ref, active, opener])
}

/** Esc closes an open sheet, unless a menu, list or dialog over it takes the key first. */
export function useSheetEscape(isOpen: boolean, close: () => void) {
  useEffect(() => {
    if (!isOpen) return
    let layered = false
    let tooltip = false
    const before = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      layered = !!document.querySelector(LAYERS)
      tooltip = !!document.querySelector('[role="tooltip"]')
    }
    // Radix closes a tooltip on Esc and marks the key handled, which mustn't keep the sheet open.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || layered || (e.defaultPrevented && !tooltip)) return
      // Blur first so a draft in the panel saves before it unmounts.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      close()
    }
    addEventListener('keydown', before, true)
    addEventListener('keydown', onKeyDown)
    return () => {
      removeEventListener('keydown', before, true)
      removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen, close])
}

