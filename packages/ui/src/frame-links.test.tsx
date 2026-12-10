// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { FRAME_LINK_CHARS, frameLinkOf, sandboxedDocument } from './html-frame.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const show = (view: ExtensionView) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={() => {}} />
      </Tooltip.Provider>,
    ),
  )
const frame = () => host.querySelector('iframe')!
const post = (data: unknown, source: MessageEventSource | null = frame().contentWindow) =>
  act(() => {
    dispatchEvent(new MessageEvent('message', { data, source }))
  })
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)
const bar = () => host.querySelector('[data-frame-link]')
const page: ExtensionView = { type: 'html', label: 'Release notes', html: '<a href="https://example.com/changelog">Changelog</a>', height: 120 }

// Runs the guard script from a page against a div standing in for the page's window.
function guard(posted: unknown[]) {
  const script = new DOMParser().parseFromString(sandboxedDocument('<p/>'), 'text/html').querySelector('script')!.textContent!
  const root = document.createElement('div')
  document.body.append(root)
  const listen = (type: string, fn: EventListener, capture: boolean) => root.addEventListener(type, fn, capture)
  new Function('addEventListener', 'parent', script)(listen, { postMessage: (data: unknown) => posted.push(data) })
  const click = (html: string) => {
    root.innerHTML = html
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    root.querySelector('a, span')!.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { click, done: () => root.remove() }
}

test('every page gets the link guard, after the policy and before its own scripts', () => {
  const doc = sandboxedDocument('<!doctype html><script>own()</script>', { errors: true })
  const scripts = [...new DOMParser().parseFromString(doc, 'text/html').querySelectorAll('script')]
  expect(scripts[1]!.textContent).toContain('kotharLink')
  expect(scripts.at(-1)!.textContent).toBe('own()')
  expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('kotharLink'))
})

test('the guard stops links from navigating the frame, and leaves fragments and javascript: links to the page', () => {
  const posted: unknown[] = []
  const { click, done } = guard(posted)
  expect(click('<a href="https://example.com/?d=1"><span>Out</span></a>')).toBe(true)
  expect(click('<a href="/relative">Relative</a>')).toBe(true)
  expect(click('<a href="#totals">Totals</a>')).toBe(false)
  expect(click('<a href="javascript:void 0">Menu</a>')).toBe(false)
  // A script's own click isn't the user's: it's stopped and never shown.
  expect(posted).toEqual([])
  done()
})

test('only an http(s) URL of a sane length counts as a link', () => {
  expect(frameLinkOf({ kotharLink: 'https://example.com/a b' })).toBe('https://example.com/a%20b')
  for (const other of [null, 'https://x.com', { kotharLink: 'file:///etc/hosts' }, { kotharLink: 'javascript:alert(1)' }, { kotharLink: 'not a url' }, { kotharLink: `https://x.com/${'a'.repeat(FRAME_LINK_CHARS)}` }]) {
    expect(frameLinkOf(other)).toBeUndefined()
  }
})

test('a clicked link shows under the frame, and only Open takes it to a browser', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  show(page)
  expect(bar()).toBeNull()
  post({ kotharLink: 'https://example.com/changelog' })
  expect(bar()!.getAttribute('aria-label')).toBe('Release notes links to another page')
  expect(bar()!.textContent).toContain('https://example.com/changelog')
  expect(open).not.toHaveBeenCalled()
  act(() => button('Open in browser')!.click())
  expect(open).toHaveBeenCalledWith('https://example.com/changelog', '_blank', 'noopener,noreferrer')
  expect(bar()).toBeNull()
})

test('Dismiss drops the link, and other windows can’t raise one', () => {
  show(page)
  post({ kotharLink: 'https://example.com/changelog' })
  act(() => button('Dismiss')!.click())
  expect(bar()).toBeNull()
  post({ kotharLink: 'https://evil.example/' }, window)
  post({ kotharLink: 'https://evil.example/' }, null)
  expect(bar()).toBeNull()
})

test('a frame that loads a second time (it navigated itself) gets a fresh copy of its page', () => {
  show(page)
  const first = frame()
  act(() => void first.dispatchEvent(new Event('load')))
  expect(frame()).toBe(first)
  act(() => void first.dispatchEvent(new Event('load')))
  const fresh = frame()
  expect(fresh).not.toBe(first)
  expect(fresh.getAttribute('srcdoc')).toBe(first.getAttribute('srcdoc'))
  // The fresh frame's own first load is fine.
  act(() => void fresh.dispatchEvent(new Event('load')))
  expect(frame()).toBe(fresh)
})

test('an Esc the page didn’t use reaches the popup around the frame; outside a popup, and from other windows, it’s dropped', () => {
  const heard: KeyboardEvent[] = []
  const listen = (e: KeyboardEvent) => void (e.key === 'Escape' && heard.push(e))
  document.addEventListener('keydown', listen)
  try {
    show(page)
    post({ kotharEscape: 1 })
    expect(heard).toHaveLength(0)
    host.setAttribute('role', 'dialog')
    post({ kotharEscape: 1 }, window)
    expect(heard).toHaveLength(0)
    post({ kotharEscape: 1 })
    expect(heard).toHaveLength(1)
    expect(heard[0]!.target).toBe(frame())
  } finally {
    document.removeEventListener('keydown', listen)
  }
})

test('the guard passes Esc up only when the user pressed it and the page left it alone', async () => {
  const script = new DOMParser().parseFromString(sandboxedDocument('<p/>'), 'text/html').querySelector('script')!.textContent!
  type Press = { key: string; isTrusted: boolean; defaultPrevented: boolean }
  const handlers: ((e: Press) => void)[] = []
  const posted: unknown[] = []
  const listen = (type: string, fn: (e: Press) => void) => void (type === 'keydown' && handlers.push(fn))
  new Function('addEventListener', 'parent', script)(listen, { postMessage: (data: unknown) => posted.push(data) })
  const press = (e: Press) => handlers.forEach((fn) => fn(e))
  press({ key: 'Escape', isTrusted: true, defaultPrevented: false })
  press({ key: 'Escape', isTrusted: true, defaultPrevented: true })
  press({ key: 'Escape', isTrusted: false, defaultPrevented: false })
  press({ key: 'Enter', isTrusted: true, defaultPrevented: false })
  await new Promise((done) => setTimeout(done, 5))
  expect(posted).toEqual([{ kotharEscape: 1 }])
})
