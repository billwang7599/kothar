// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer } from './extension-view.tsx'
import { FRAME_SEND_CHARS, frameSendOf, sandboxedDocument } from './html-frame.tsx'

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
})

const show = (view: ExtensionView, act_: (a: ExtensionAction) => void = () => {}) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={act_} />
      </Tooltip.Provider>,
    ),
  )
const post = (data: unknown, source: MessageEventSource | null = host.querySelector('iframe')!.contentWindow) =>
  act(() => {
    dispatchEvent(new MessageEvent('message', { data, source }))
  })
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)
const request = () => host.querySelector('[data-frame-send]')

const picker: ExtensionView = { type: 'html', label: 'Theme picker', html: '<button>Blue</button>', height: 120, send: 'pick' }

test('the page gets kothar.send only when the view takes messages, after the policy', () => {
  const doc = sandboxedDocument('<p/>', { send: true })
  expect(doc).toContain('window.kothar=Object.freeze({send:')
  expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('window.kothar'))
  expect(sandboxedDocument('<p/>', { errors: true })).not.toContain('window.kothar')
})

test('only a non-empty string counts as a request, trimmed and cut to size', () => {
  expect(frameSendOf({ kotharSend: '  Use blue \n' })).toBe('Use blue')
  expect(frameSendOf({ kotharSend: 'x'.repeat(5000) })).toHaveLength(FRAME_SEND_CHARS)
  for (const other of [null, 'Use blue', { kotharSend: 4 }, { kotharSend: '  ' }, { kotharFrameError: 'x' }]) {
    expect(frameSendOf(other)).toBeUndefined()
  }
})

test('a request shows under the frame and reaches the extension only when the user clicks Send', () => {
  const sent: ExtensionAction[] = []
  show(picker, (a) => sent.push(a))
  expect(request()).toBeNull()
  post({ kotharSend: 'Use the blue theme' })
  expect(request()!.getAttribute('aria-label')).toBe('Theme picker wants to send a message')
  expect(request()!.textContent).toContain('Use the blue theme')
  expect(sent).toEqual([])
  act(() => button('Send')!.click())
  expect(sent).toEqual([{ name: 'pick', value: 'Use the blue theme' }])
  expect(request()).toBeNull()
})

test('Dismiss drops it, a newer request replaces an older one, and other windows are ignored', () => {
  const sent: ExtensionAction[] = []
  show(picker, (a) => sent.push(a))
  post({ kotharSend: 'Blue' })
  act(() => button('Dismiss')!.click())
  expect(request()).toBeNull()
  post({ kotharSend: 'Blue' })
  post({ kotharSend: 'Green' })
  expect(request()!.textContent).not.toContain('Blue')
  post({ kotharSend: 'From another window' }, window)
  post({ kotharSend: 'From nowhere' }, null)
  expect(request()!.textContent).toContain('Green')
  act(() => button('Send')!.click())
  expect(sent).toEqual([{ name: 'pick', value: 'Green' }])
})

test('a view without send never shows a request, and its errors still go through', () => {
  const sent: ExtensionAction[] = []
  show({ type: 'html', label: 'Chart', html: '<p/>', errors: 'error' }, (a) => sent.push(a))
  post({ kotharSend: 'Hello' })
  expect(request()).toBeNull()
  post({ kotharFrameError: 'Boom' })
  expect(sent).toEqual([{ name: 'error', value: 'Boom' }])
})

test('a new page drops a request the old one made', () => {
  show(picker)
  post({ kotharSend: 'Blue' })
  expect(request()).not.toBeNull()
  show({ ...picker, html: '<button>Green</button>' })
  expect(request()).toBeNull()
})
