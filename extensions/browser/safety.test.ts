import { expect, it } from 'vitest'
import { checkAddress, checkCdp } from './safety.ts'

const files = ['/home/me/.ssh/id_ed25519']
const drag = (data: object) => ({ type: 'drop', x: 1, y: 1, data: { items: [], dragOperationsMask: 1, ...data } })
const key = (more: object) => ({ type: 'rawKeyDown', ...more })

it.each<[string, string, unknown]>([
  // A local file going to the page.
  ['ask', 'DOM.setFileInputFiles', { files, nodeId: 4 }],
  ['ask', 'DOM.setFileInputFiles', { files: '/etc/hosts', nodeId: 4 }],
  ['allow', 'DOM.setFileInputFiles', { files: [], nodeId: 4 }],
  ['ask', 'Input.dispatchDragEvent', drag({ files })],
  ['ask', 'Input.dispatchDragEvent', drag({ items: [{ mimeType: 'text/uri-list', data: 'https://shop.test/\r\nfile:///etc/hosts' }] })],
  ['allow', 'Input.dispatchDragEvent', drag({ items: [{ mimeType: 'text/plain', data: 'milk' }] })],
  ['allow', 'Input.dispatchDragEvent', drag({ files: [] })],
  // The user's clipboard, which may hold a file or a password, going to the page: by an editing command, or by keys.
  ['ask', 'Input.dispatchKeyEvent', key({ key: 'z', commands: ['selectAll', 'paste'] })],
  ['ask', 'Input.dispatchKeyEvent', key({ key: 'z', commands: ['PasteAndMatchStyle'] })],
  ['ask', 'Input.dispatchKeyEvent', key({ key: 'v', modifiers: 2 })],
  ['ask', 'Input.dispatchKeyEvent', key({ windowsVirtualKeyCode: 86, modifiers: 4 })],
  ['ask', 'Input.dispatchKeyEvent', key({ key: 'Insert', modifiers: 8 })],
  ['allow', 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', modifiers: 2 }],
  ['allow', 'Input.dispatchKeyEvent', key({ key: 'v' })],
  ['allow', 'Input.dispatchKeyEvent', key({ key: 'a', modifiers: 2, commands: ['selectAll'] })],
  // Addresses that aren't the web, in the tab or one of its frames.
  ['ask', 'Page.navigate', { url: 'file:///etc/hosts' }],
  ['ask', 'Page.navigate', { url: 'view-source:file:///etc/hosts', frameId: 'F' }],
  ['allow', 'Page.navigate', { url: 'https://shop.test/' }],
  // A world that sees past the page's own site.
  ['ask', 'Page.createIsolatedWorld', { frameId: 'F', grantUniveralAccess: true }],
  ['allow', 'Page.createIsolatedWorld', { frameId: 'F' }],
  // As before.
  ['allow', 'DOM.getDocument', {}],
  ['allow', 'Runtime.evaluate', { expression: '1' }],
  ['ask', 'Fetch.enable', {}],
  ['ask', 'Page.setInterceptFileChooserDialog', { enabled: false }],
  ['ask', 'Network.loadNetworkResource', { url: 'file:///etc/hosts' }],
  ['refuse', 'Network.getAllCookies', {}],
  ['refuse', 'not a method', {}],
])('%s: %s %j', (verdict, method, params) => {
  expect(checkCdp(method, params as Record<string, unknown>).verdict).toBe(verdict)
})

it.each([
  'https://shop.test/', 'http://localhost:3000', 'HTTPS://SHOP.TEST', 'about:blank', 'about:blank#x', 'data:text/html,hi', 'blob:https://shop.test/1',
  'view-source:https://shop.test/',
  // Not an address Chrome opens either: it says so itself.
  'https://two words',
])('opens %s without asking', (url) => {
  expect(checkAddress(url)).toEqual({ verdict: 'allow' })
})

it.each([
  'file:///etc/hosts', 'FILE:///etc/hosts', ' file:///etc/hosts', 'fi\tle:///etc/hosts', '\u0001file:///etc/hosts', 'file:/etc/hosts', 'file://server/share',
  'view-source:file:///etc/hosts', 'View-Source:view-source:file:///etc/hosts', 'filesystem:file:///x', 'javascript:alert(1)', 'java\nscript:alert(1)',
  'chrome://settings/', 'about:settings', 'devtools://devtools/x', 'chrome-extension://abc/x', 'mailto:a@b.test', 'zoommtg://join', 'nonsense', '',
])('asks before opening %j', (url) => {
  expect(checkAddress(url).verdict).toBe('ask')
})
