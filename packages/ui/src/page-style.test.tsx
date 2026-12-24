// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { THEME_TOKENS } from '@kothar/core/shared'
import { ICONS } from '@kothar/core/shared'
import { appCsp, frameCsp, HtmlFrame, sandboxedDocument } from './html-frame.tsx'
import { PAGE_DEFAULTS, pageTokens } from './page-style.ts'
import { chooseAppearance, startAppearance, THEMES } from './themes.tsx'
import { KIT_CSS } from './frame/kit-css.ts'
import { KIT_COMPONENTS } from './frame/kit-react.ts'
import { STYLE_KEY, tokensOf } from './frame/kit-tokens.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const parse = (doc: string) => new DOMParser().parseFromString(doc, 'text/html')
const kitUrl = `${location.origin}/frame/kothar.js`

test("a themed page gets Kothar's tokens and the page kit before its own styles", () => {
  startAppearance()
  chooseAppearance({ theme: 'default', scheme: 'dark' })
  const doc = sandboxedDocument('<style>h1{color:red}</style><h1>Hi</h1>', { theme: true })
  const page = parse(doc)
  const tokens = page.getElementById('kothar-tokens')!
  for (const token of THEME_TOKENS) expect(tokens.textContent).toContain(`--k-${token}: ${THEMES.default.dark[token]};`)
  for (const name of ['--k-font:', '--k-mono:', '--k-text-ui:', '--k-radius:', '--k-shadow-raised:', '--k-ease:', '--k-fast:', '--k-control:'])
    expect(tokens.textContent).toContain(name)
  const kit = page.querySelector(`script[src="${kitUrl}"]`)!
  expect(kit).not.toBeNull()
  // Tokens and kit come before the page's own style, which therefore wins any tie.
  const own = [...page.querySelectorAll('style')].find((style) => style.textContent === 'h1{color:red}')!
  expect(tokens.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(kit.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('a plain page (no theme) gets none of it and draws on white as before', () => {
  const doc = sandboxedDocument('<p>Hi</p>')
  expect(doc).not.toContain('kothar-tokens')
  expect(doc).not.toContain('/frame/kothar.js')
  expect(frameCsp()).not.toContain('kothar.js')
  show({ html: '<p>Hi</p>', label: 'Plain' })
  const frame = host.querySelector('iframe')!
  expect(frame.style.backgroundColor).toBe('rgb(255, 255, 255)')
  expect(frame.getAttribute('csp')).toBe(frameCsp())
})

test("the policy is the same strict one, adding only the kit's one exact URL to scripts", () => {
  const plain = frameCsp().split('; ')
  const themed = frameCsp(false, [], true).split('; ')
  expect(themed.length).toBe(plain.length)
  themed.forEach((directive, i) => {
    if (directive.startsWith('script-src')) expect(directive).toBe(`${plain[i]} ${kitUrl}`)
    else expect(directive).toBe(plain[i])
  })
  expect(frameCsp(false, [], true)).toContain("connect-src 'none'")
  expect(frameCsp(false, [], true)).toContain('font-src data:;')
  show({ html: '<p>Hi</p>', label: 'Themed', theme: true })
  const frame = host.querySelector('iframe')!
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
  expect(frame.getAttribute('csp')).toBe(frameCsp(false, [], true))
  expect(frame.style.backgroundColor).toBe('transparent')
})

test('an MCP App (a policy of its own) only follows the scheme: no kit, no tokens', () => {
  const doc = sandboxedDocument('<p>App</p>', { policy: appCsp(), theme: true })
  expect(doc).toContain('<meta name="color-scheme" content="light dark">')
  expect(doc).not.toContain('kothar-tokens')
  expect(doc).not.toContain('/frame/kothar.js')
})

test("a Tailwind page gets Kothar's tokens as its theme; others don't", () => {
  const doc = parse(sandboxedDocument('<p class="bg-panel">Hi</p>', { theme: true, libraries: ['tailwind'] }))
  const theme = doc.querySelector('style[type="text/tailwindcss"]')!.textContent!
  expect(theme).toContain('--color-panel: var(--k-panel);')
  expect(theme).toContain('--radius-kothar: var(--k-radius);')
  expect(theme).toContain('--font-sans: var(--k-font);')
  expect(sandboxedDocument('<p>Hi</p>', { theme: true })).not.toContain('text/tailwindcss')
  expect(sandboxedDocument('<p>Hi</p>', { libraries: ['tailwind'] })).not.toContain('text/tailwindcss')
})

const show = (props: Parameters<typeof HtmlFrame>[0]) => act(() => root.render(<HtmlFrame {...props} />))

test('a themed page follows a change of theme without reloading: the new tokens are posted to it', async () => {
  startAppearance()
  chooseAppearance({ theme: 'default', scheme: 'dark' })
  show({ html: '<p>Hi</p>', label: 'Themed', theme: true })
  const frame = host.querySelector('iframe')!
  const doc = frame.getAttribute('srcdoc')
  const post = vi.fn()
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage: post }, configurable: true })
  act(() => chooseAppearance({ scheme: 'light' }))
  await vi.waitFor(() => expect(post).toHaveBeenCalled())
  const [message, origin] = post.mock.calls.at(-1)!
  expect(origin).toBe('*')
  expect(message[STYLE_KEY]).toContain(`--k-bg: ${THEMES.default.light.bg};`)
  // The page itself is the same, so the frame doesn't reload.
  expect(host.querySelector('iframe')!.getAttribute('srcdoc')).toBe(doc)
  // Glass too.
  act(() => chooseAppearance({ theme: 'glass' }))
  await vi.waitFor(() => expect(post.mock.calls.at(-1)![0][STYLE_KEY]).toContain(`--k-panel: ${THEMES.glass.light.panel};`))
  expect(host.querySelector('iframe')!.getAttribute('srcdoc')).toBe(doc)
})

test("a themed page takes Kothar's scheme as its own color-scheme, not the computer's", async () => {
  // The computer is dark here (matchMedia above). Chromium answers a frame's prefers-color-scheme with the computer's
  // setting, so the page's light-dark() follows Kothar only through its root's color-scheme.
  startAppearance()
  chooseAppearance({ theme: 'default', scheme: 'light' })
  show({ html: '<p>Hi</p>', label: 'Themed', theme: true })
  const frame = host.querySelector('iframe')!
  expect(frame.getAttribute('srcdoc')).toContain('color-scheme: light; }')
  const post = vi.fn()
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage: post }, configurable: true })
  act(() => chooseAppearance({ scheme: 'dark' }))
  await vi.waitFor(() => expect(post.mock.calls.at(-1)?.[0][STYLE_KEY]).toContain('color-scheme: dark; }'))
})

test('a frame that leaves the screen stops getting tokens', async () => {
  startAppearance()
  show({ html: '<p>Hi</p>', label: 'Themed', theme: true })
  const frame = host.querySelector('iframe')!
  const post = vi.fn()
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage: post }, configurable: true })
  act(() => root.render(<p>Gone</p>))
  act(() => chooseAppearance({ scheme: 'dark' }))
  act(() => chooseAppearance({ scheme: 'light' }))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(post).not.toHaveBeenCalled()
})

test('a font, size or weight the user picks reaches the page as its tokens', () => {
  expect(pageTokens()).toContain('--k-weight: 400;')
  document.documentElement.style.setProperty('--sans', "'Inter', sans-serif")
  document.documentElement.style.setProperty('--text-ui', '15px')
  document.documentElement.style.setProperty('--weight', '500')
  try {
    expect(pageTokens()).toContain("--k-font: 'Inter', sans-serif;")
    expect(pageTokens()).toContain('--k-text-ui: 15px;')
    expect(pageTokens()).toContain('--k-weight: 500;')
  } finally {
    for (const name of ['--sans', '--text-ui', '--weight']) document.documentElement.style.removeProperty(name)
  }
})

test('a value that could break out of the style is dropped', () => {
  document.documentElement.style.setProperty('--accent', 'red</style><script>x()</script>')
  try {
    expect(pageTokens()).not.toContain('<')
    expect(pageTokens()).not.toContain('--k-accent:')
  } finally {
    document.documentElement.style.removeProperty('--accent')
  }
})

test("the tokens' defaults are styles.css's own values", () => {
  const css = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
  const rootRule = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')))
  // A size may be written as its value times the app's text scale (Appearance), which is 1 by default.
  for (const [name, value] of Object.entries(PAGE_DEFAULTS))
    expect([`--${name}: ${value};`, `--${name}: calc(${value} * var(--text-scale));`].some((rule) => rootRule.includes(rule))).toBe(true)
})

// A selector list's selectors: split at commas outside parentheses.
function topLevel(list: string) {
  const parts = ['']
  let depth = 0
  for (const c of list) {
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += c
  }
  return parts.map((part) => part.trim())
}

test("the kit's styles all lose to the page's own: one cascade layer, and no specificity", () => {
  expect(KIT_CSS.startsWith('@layer theme, base, kothar, components, utilities;\n@layer kothar {')).toBe(true)
  const body = KIT_CSS.slice(KIT_CSS.indexOf('@layer kothar {') + '@layer kothar {'.length)
  // Every rule's selector, outside at-rules: each is :root (custom properties only) or wrapped in :where(). A
  // keyframe's stops (from, to, n%) aren't selectors.
  const selectors = [...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)].map((m) => m[2]!.trim())
  expect(selectors.length).toBeGreaterThan(60)
  for (const selector of selectors) {
    if (selector === ':root' || /^(from|to|[\d.]+%)$/.test(selector)) continue
    for (const part of topLevel(selector)) expect(part).toMatch(/^:where\(.*\)(::?[a-z-]+)?$/)
  }
})

test("the kit draws plain HTML and every piece the docs name, and every one of Kothar's icons", () => {
  for (const selector of ['html', 'body', 'h1', 'a[href]', 'code', 'pre', 'hr', 'table', 'th', 'kbd', 'blockquote', ':focus-visible', '::selection'])
    expect(KIT_CSS).toContain(selector)
  expect(KIT_CSS).toMatch(/:where\(button, \.k-button\)/)
  expect(KIT_CSS).toMatch(/textarea, select\)/)
  for (const piece of ['k-primary', 'k-ghost', 'k-danger', 'k-small', 'k-icon-button', 'k-switch', 'k-card', 'k-row', 'k-row-text', 'k-row-subtitle', 'k-badge', 'k-meter', 'k-empty', 'k-label', 'k-icon'])
    expect(KIT_CSS).toContain(`.${piece}`)
  for (const icon of ICONS) expect(KIT_CSS).toContain(`.k-icon[data-icon='${icon}']`)
  expect(KIT_CSS).toContain('scrollbar-color: var(--k-border) transparent')
  expect(KIT_CSS).not.toMatch(/#[0-9a-f]{3,8}\b/i)
})

test("React pages' pieces render the kit's classes and pass the page's own through", () => {
  const { Badge, Button, Card, Empty, Icon, Label, Row, Switch } = KIT_COMPONENTS
  const html = renderToStaticMarkup(
    <Card className="mine">
      <Label>Deploys</Label>
      <Row title="Production" subtitle="Live" icon="globe">
        <Badge tone="green">Live</Badge>
        <Switch checked label="On" onChange={() => {}} />
      </Row>
      <Button variant="primary">Deploy</Button>
      <Button>Plain</Button>
      <Button variant="ghost" size="icon" icon="search" label="Search" style={{ color: 'red' }} />
      <Empty icon="search" title="Nothing yet">Deploy to see it here.</Empty>
      <Icon name="brain" size={20} label="Memory" />
    </Card>,
  )
  const page = parse(html)
  expect(page.querySelector('.k-card.mine')).not.toBeNull()
  expect(page.querySelector('.k-label')!.textContent).toBe('Deploys')
  expect(page.querySelector('.k-row .k-row-title')!.textContent).toBe('Production')
  expect(page.querySelector('.k-row .k-row-subtitle')!.textContent).toBe('Live')
  expect(page.querySelector('.k-row > .k-icon[data-icon="globe"]')).not.toBeNull()
  expect(page.querySelector('.k-badge.k-green')!.textContent).toBe('Live')
  const toggle = page.querySelector('input.k-switch')!
  expect(toggle.getAttribute('role')).toBe('switch')
  expect(toggle.getAttribute('aria-label')).toBe('On')
  expect(toggle.hasAttribute('checked')).toBe(true)
  const [primary, plain, icon] = [...page.querySelectorAll('button')]
  expect(primary!.className).toBe('k-primary')
  expect(plain!.hasAttribute('class')).toBe(false)
  expect(icon!.className).toBe('k-ghost k-icon-button')
  expect(icon!.getAttribute('aria-label')).toBe('Search')
  expect(icon!.getAttribute('style')).toBe('color:red')
  expect(icon!.querySelector('.k-icon[data-icon="search"]')!.getAttribute('aria-hidden')).toBe('true')
  expect(page.querySelector('.k-empty strong')!.textContent).toBe('Nothing yet')
  expect(page.querySelector('.k-empty p')!.textContent).toBe('Deploy to see it here.')
  const brain = page.querySelector('.k-icon[data-icon="brain"]')!
  expect(brain.getAttribute('role')).toBe('img')
  expect(brain.getAttribute('style')).toBe('width:20px;height:20px')
})

test("a React page's switch reports its new value", () => {
  const onChange = vi.fn()
  act(() => root.render(<KIT_COMPONENTS.Switch checked={false} onChange={onChange} label="Deploy" />))
  act(() => host.querySelector('input')!.click())
  expect(onChange).toHaveBeenCalledWith(true)
})

test('the kit in the page takes only the window’s token messages, as plain style text', async () => {
  const tokens = document.createElement('style')
  tokens.id = 'kothar-tokens'
  tokens.textContent = ':root { --k-bg: #000; }'
  document.head.append(tokens)
  await import('./frame/kit.ts')
  // The kit's own styles are in.
  expect(document.getElementById('kothar-kit')!.textContent).toContain('@layer kothar')
  // In jsdom the window is its own parent: a message from it stands for Kothar's window.
  window.dispatchEvent(new MessageEvent('message', { data: { [STYLE_KEY]: ':root { --k-bg: #fff; }' }, source: window }))
  expect(tokens.textContent).toBe(':root { --k-bg: #fff; }')
  // From anyone else, or not plain style text: ignored.
  const other = document.createElement('iframe')
  document.body.append(other)
  window.dispatchEvent(new MessageEvent('message', { data: { [STYLE_KEY]: ':root { --k-bg: red; }' }, source: other.contentWindow }))
  window.dispatchEvent(new MessageEvent('message', { data: { [STYLE_KEY]: '</style><script>x()</script>' }, source: window }))
  expect(tokens.textContent).toBe(':root { --k-bg: #fff; }')
  expect(tokensOf({ [STYLE_KEY]: 'x'.repeat(9000) })).toBeUndefined()
  other.remove()
  tokens.remove()
})
