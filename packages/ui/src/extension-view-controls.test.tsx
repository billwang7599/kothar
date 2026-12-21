// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { ExtensionViewer, MarketplaceLinkContext, SettingsLinkContext } from './extension-view.tsx'
import { ConfirmDialog } from './controls.tsx'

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

const show = (view: ExtensionView, set?: (key: string, value: string | number | boolean) => void) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={() => {}} set={set} />
      </Tooltip.Provider>,
    ),
  )

test("a switch shows its space setting's value and saves a flip", () => {
  const saved: unknown[][] = []
  show({ type: 'stack', children: [{ type: 'switch', setting: 'auto', label: 'Run on its own', value: true }] }, (k, v) =>
    saved.push([k, v]),
  )
  const toggle = host.querySelector('button[role="switch"]') as HTMLButtonElement
  expect(toggle.getAttribute('aria-label')).toBe('Run on its own')
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  act(() => toggle.click())
  expect(saved).toEqual([['auto', false]])
})

test('a picker shows the picked option, and without a way to save, its controls are off', () => {
  show({
    type: 'picker',
    setting: 'size',
    label: 'Size',
    value: 2,
    options: [
      { value: 1, label: 'Small' },
      { value: 2, label: 'Large' },
    ],
  })
  const trigger = host.querySelector('button[aria-label="Size"]') as HTMLButtonElement
  expect(trigger.textContent).toContain('Large')
  expect(trigger.disabled).toBe(true)
  show({ type: 'switch', setting: 'auto', label: 'Auto', value: false })
  expect((host.querySelector('button[role="switch"]') as HTMLButtonElement).disabled).toBe(true)
})

test('a button with confirm acts only once the user confirms', async () => {
  const acted: unknown[] = []
  const view: ExtensionView = {
    type: 'button',
    label: 'Delete summaries',
    action: { name: 'delete', value: 'tree' },
    confirm: { text: 'Delete them?', body: 'They are rebuilt with model calls.', ok: 'Delete summaries', danger: true },
  }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(action) => acted.push(action)} />
        <ConfirmDialog />
      </Tooltip.Provider>,
    ),
  )
  const answer = async (ok: boolean) => {
    const dialog = document.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('They are rebuilt with model calls.')
    const button = [...dialog.querySelectorAll('button')].find((b) => b.textContent === (ok ? 'Delete summaries' : 'Cancel'))!
    await act(async () => button.click())
  }
  await act(async () => (host.querySelector('button') as HTMLButtonElement).click())
  expect(acted).toEqual([])
  await answer(false)
  expect(acted).toEqual([])
  await act(async () => (host.querySelector('button') as HTMLButtonElement).click())
  await answer(true)
  expect(acted).toEqual([{ name: 'delete', value: 'tree' }])
})

test('text with copy gets a copy button for its text', () => {
  show({ type: 'text', text: '/garage/chats', mono: true, copy: true })
  expect(host.querySelector('button[aria-label="Copy /garage/chats"]')).not.toBeNull()
})

test('text with reveal gets a Show in Finder button that asks for its path', () => {
  const revealed: string[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer
          view={{ type: 'text', text: '/garage/chats', mono: true, copy: true, reveal: true }}
          act={() => {}}
          reveal={(path) => revealed.push(path)}
        />
      </Tooltip.Provider>,
    ),
  )
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show in Finder')!
  act(() => button.click())
  expect(revealed).toEqual(['/garage/chats'])
  expect(host.querySelector('button[aria-label="Copy /garage/chats"]')).not.toBeNull()
})

test('a form keeps what is typed and sends every field on submit; cancel sends its own action', () => {
  const acted: unknown[] = []
  const view: ExtensionView = {
    type: 'form',
    key: 'new',
    fields: [
      { name: 'name', label: 'Name', value: 'Tests' },
      { name: 'body', label: 'Note', rows: 6 },
    ],
    submit: { label: 'Save', action: 'save' },
    cancel: { label: 'Cancel', action: { name: 'cancel' } },
  }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(action) => acted.push(action)} />
      </Tooltip.Provider>,
    ),
  )
  const box = host.querySelector('textarea[aria-label="Note"]') as HTMLTextAreaElement
  expect((host.querySelector('input[aria-label="Name"]') as HTMLInputElement).value).toBe('Tests')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(box, 'npm test')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const buttons = [...host.querySelectorAll('button')]
  act(() => buttons.find((b) => b.textContent === 'Save')!.click())
  act(() => buttons.find((b) => b.textContent === 'Cancel')!.click())
  expect(acted).toEqual([{ name: 'save', value: { name: 'Tests', body: 'npm test' } }, { name: 'cancel' }])
})

test('in a multi-line box Enter adds a line and ⌘Enter or Ctrl+Enter submits what is typed', () => {
  const acted: unknown[] = []
  const view: ExtensionView = {
    type: 'form',
    key: 'commit',
    fields: [{ name: 'message', label: 'Message', rows: 3 }],
    submit: { label: 'Commit', action: 'commit' },
  }
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(action) => acted.push(action)} />
      </Tooltip.Provider>,
    ),
  )
  const box = host.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(box, 'Fix it\n\nWhy')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const press = (keys: KeyboardEventInit) => {
    const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...keys })
    act(() => void box.dispatchEvent(e))
    return e
  }
  // Plain Enter and Shift+Enter are the box's own: a new line, nothing sent.
  expect(press({}).defaultPrevented).toBe(false)
  expect(press({ shiftKey: true }).defaultPrevented).toBe(false)
  expect(acted).toEqual([])
  expect(press({ metaKey: true }).defaultPrevented).toBe(true)
  expect(press({ ctrlKey: true }).defaultPrevented).toBe(true)
  expect(acted).toEqual([
    { name: 'commit', value: { message: 'Fix it\n\nWhy' } },
    { name: 'commit', value: { message: 'Fix it\n\nWhy' } },
  ])
  // Not while an input method is still composing the word.
  press({ metaKey: true, isComposing: true })
  expect(acted).toHaveLength(2)
})

test('a form field marked autofocus takes the cursor when the form first shows, and not again as it draws', () => {
  const form = (placeholder: string): ExtensionView => ({
    type: 'form',
    key: 'new',
    fields: [
      { name: 'name', label: 'Name' },
      { name: 'question', label: 'Question', rows: 4, placeholder, autofocus: true },
    ],
    submit: { label: 'Research', action: 'start' },
  })
  show(form('Such as…'))
  expect(document.activeElement).toBe(host.querySelector('textarea[aria-label="Question"]'))
  // The user moves on; the panel drawing again leaves the cursor where they put it.
  const name = host.querySelector('input[aria-label="Name"]') as HTMLInputElement
  act(() => name.focus())
  show(form('Such as, again…'))
  expect(document.activeElement).toBe(name)
  // Without autofocus, a form takes nothing.
  act(() => name.blur())
  show({ type: 'form', key: 'other', fields: [{ name: 'note', label: 'Note' }], submit: { label: 'Save', action: 'save' } })
  expect(document.activeElement).toBe(document.body)
})

test('a kothar:settings link opens that Settings page at its anchor, and is plain text where nothing opens Settings', () => {
  const opened: unknown[][] = []
  const view: ExtensionView = { type: 'link', text: 'Edit it', url: 'kothar:settings/extension:notes#prompt-notes-tone' }
  act(() =>
    root.render(
      <SettingsLinkContext.Provider value={(page, anchor) => opened.push([page, anchor])}>
        <Tooltip.Provider>
          <ExtensionViewer view={view} act={() => {}} />
        </Tooltip.Provider>
      </SettingsLinkContext.Provider>,
    ),
  )
  expect(host.querySelector('a')).toBeNull()
  act(() => (host.querySelector('button') as HTMLButtonElement).click())
  expect(opened).toEqual([['extension:notes', 'prompt-notes-tone']])
  show(view)
  expect(host.querySelector('button')).toBeNull()
  expect(host.textContent).toBe('Edit it')
  show({ type: 'link', text: 'Site', url: 'https://example.com' })
  expect(host.querySelector('a')?.getAttribute('href')).toBe('https://example.com')
})

test("MCP's Add servers… link opens the Marketplace on MCP servers, not Settings", () => {
  const market: string[] = []
  const settings: unknown[][] = []
  const view: ExtensionView = { type: 'link', text: 'Add servers…', url: 'kothar:marketplace/tool' }
  act(() =>
    root.render(
      <SettingsLinkContext.Provider value={(page, anchor) => settings.push([page, anchor])}>
        <MarketplaceLinkContext.Provider value={(kind) => market.push(kind)}>
          <Tooltip.Provider>
            <ExtensionViewer view={view} act={() => {}} />
          </Tooltip.Provider>
        </MarketplaceLinkContext.Provider>
      </SettingsLinkContext.Provider>,
    ),
  )
  const add = host.querySelector('button')!
  expect(add.textContent).toBe('Add servers…')
  expect(add.className).toContain('min-h-24')
  act(() => add.click())
  expect(market).toEqual(['tool'])
  expect(settings).toEqual([])
  // Without a way to open the Marketplace (in a test, say), it's plain text, like a Settings link.
  show(view)
  expect(host.querySelector('button')).toBeNull()
  expect(host.textContent).toBe('Add servers…')
})

test("a list row's kothar:settings link opens Settings too, as Fix in Settings on a failing MCP server does", () => {
  const opened: unknown[][] = []
  const view: ExtensionView = {
    type: 'list',
    items: [{ key: 'linear', label: 'Linear', description: 'Failed: no key', link: { text: 'Fix in Settings', url: 'kothar:settings/extension:mcp' } }],
  }
  act(() =>
    root.render(
      <SettingsLinkContext.Provider value={(page, anchor) => opened.push([page, anchor])}>
        <Tooltip.Provider>
          <ExtensionViewer view={view} act={() => {}} />
        </Tooltip.Provider>
      </SettingsLinkContext.Provider>,
    ),
  )
  expect(host.querySelector('a')).toBeNull()
  const fix = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Fix in Settings')!
  expect(fix.className).toContain('min-h-24')
  act(() => fix.click())
  expect(opened).toEqual([['extension:mcp', undefined]])
})

test("a card's long title wraps instead of being cut short, and its badges wrap under it in a narrow panel", () => {
  const title = 'Permission answered for a command that reaches the network: curl https://example.com/a/long/path'
  show({ type: 'card', title, open: false, badges: [{ text: 'Kothar' }, { text: 'Allowed' }, { text: '12:00:00' }], children: [] })
  const shown = [...host.querySelectorAll('span')].find((s) => s.textContent === title)!
  expect(shown.className).not.toContain('truncate')
  expect(shown.parentElement!.parentElement!.className).toContain('flex-wrap')
})

test('a button with an icon is drawn as the icon alone, named by its label, and still sends its action', () => {
  const acted: unknown[] = []
  const view: ExtensionView = { type: 'button', label: 'Refresh', icon: 'refresh', variant: 'primary', action: { name: 'refresh' }, hint: 'Look at git again' }
  act(() => root.render(<Tooltip.Provider><ExtensionViewer view={view} act={(a) => acted.push(a)} /></Tooltip.Provider>))
  const button = host.querySelector('button')!
  expect(button.getAttribute('aria-label')).toBe('Refresh')
  expect(button.dataset.iconButton).toBe('refresh')
  expect(button.textContent).toBe('')
  expect(button.querySelector('svg path')!.getAttribute('d')).toBeTruthy()
  // Always a ghost square, whatever the variant: an icon button is a quiet tool.
  expect(button.className).toContain('size-24')
  expect(button.className).toContain('place-items-center')
  act(() => button.click())
  expect(acted).toEqual([{ name: 'refresh' }])
})

// Draws the view, keeping every action it sends.
const showActing = (view: ExtensionView) => {
  const sent: { name: string; value?: unknown }[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer view={view} act={(a) => void sent.push(a)} />
      </Tooltip.Provider>,
    ),
  )
  return sent
}

test('a button with switch is the standard switch: pressed is on, and a click sends its action without folding the section', () => {
  const sent = showActing({
    type: 'section',
    title: 'Learned',
    fold: 'fold',
    open: true,
    buttons: [{ type: 'button', label: 'Learned on', switch: true, pressed: true, hint: 'Send Learned to sessions', action: { name: 'on', value: false } }],
    children: [{ type: 'text', text: 'A rule' }],
  })
  const toggle = host.querySelector('[data-section-buttons] button[role="switch"]') as HTMLButtonElement
  expect(toggle.getAttribute('aria-label')).toBe('Learned on')
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  act(() => toggle.click())
  expect(sent).toEqual([{ name: 'on', value: false }])
  // Only the switch toggles: the header didn't fold, and no fold action went.
  expect(host.querySelector('[data-section-title]')!.closest('button')!.getAttribute('aria-expanded')).toBe('true')
})

test('a list row’s switch button sends its own action, never the row’s', () => {
  const sent = showActing({
    type: 'list',
    items: [{ key: 'gh', label: 'GitHub', action: { name: 'open', value: 'gh' }, button: { label: 'GitHub on', switch: true, pressed: false, action: { name: 'flip', value: 'gh' } } }],
  })
  const toggle = host.querySelector('[data-row-actions] button[role="switch"]') as HTMLButtonElement
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  act(() => toggle.click())
  expect(sent).toEqual([{ name: 'flip', value: 'gh' }])
  act(() => (host.querySelector('button[data-row]') as HTMLButtonElement).click())
  expect(sent.at(-1)).toEqual({ name: 'open', value: 'gh' })
})

test('a grouped list is a Settings group: capped width, one gliding wash under whole rows, hairlines, and only the switch toggles', () => {
  const sent = showActing({
    type: 'list',
    grouped: true,
    items: [
      { key: 'all', label: 'All spaces', description: 'New spaces too', button: { label: 'All spaces', switch: true, pressed: false, action: { name: 'share', value: 'all' } } },
      { key: 'gym', label: 'gym', button: { label: 'gym', switch: true, pressed: true, action: { name: 'share', value: 'gym' } } },
    ],
  })
  const list = host.querySelector('ul[data-grouped]') as HTMLElement
  expect(list.className).toContain('max-w-[480px]')
  expect(list.firstElementChild!.tagName).toBe('SPAN')
  const rows = [...list.querySelectorAll('li')]
  // Each whole row (name and switch) is what the wash covers, and each row past the first has its hairline.
  expect(rows.every((row) => row.hasAttribute('data-glide-row') && row.querySelector('[role="switch"]'))).toBe(true)
  expect(rows[0]!.className).toContain('before:h-px')
  // The subtitle sits in its row, under the name.
  expect(rows[0]!.querySelector('[data-description]')!.textContent).toBe('New spaces too')
  act(() => (rows[1]!.querySelector('[data-row-label]') as HTMLElement).click())
  expect(sent).toEqual([])
  act(() => (rows[1]!.querySelector('[role="switch"]') as HTMLButtonElement).click())
  expect(sent).toEqual([{ name: 'share', value: 'gym' }])
  // A plain list keeps its own look.
  showActing({ type: 'list', items: [{ key: 'a', label: 'A' }] })
  expect(host.querySelector('ul[data-grouped]')).toBeNull()
  expect(host.querySelector('li[data-glide-row]')).toBeNull()
})

test('a stack with maxHeight scrolls inside past it, with the up-and-down edge fade; without, it grows', () => {
  showActing({ type: 'stack', children: [{ type: 'stack', maxHeight: 240, children: [{ type: 'text', text: 'One' }, { type: 'text', text: 'Two' }] }] })
  const capped = host.querySelector('[data-max-height]') as HTMLElement
  expect(capped.style.maxHeight).toBe('240px')
  expect(capped.className).toContain('overflow-y-auto')
  expect(capped.className).toContain('edge-fade-y')
  expect(capped.textContent).toBe('OneTwo')
  showActing({ type: 'stack', children: [{ type: 'text', text: 'One' }] })
  expect(host.querySelector('[data-max-height]')).toBeNull()
})

test('a section’s goTo scrolls its header into view once per new value', () => {
  const scrolled: string[] = []
  const original = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.getAttribute('aria-label') ?? '')
  }
  try {
    const files = (goTo?: string): ExtensionView => ({
      type: 'stack',
      children: ['a.ts', 'b.ts'].map((title) => ({ type: 'section', title, key: title, ...(title === 'b.ts' && goTo && { goTo }), children: [{ type: 'text', text: title }] })),
    })
    show(files())
    expect(scrolled).toEqual([])
    show(files('b.ts 1'))
    expect(scrolled).toEqual(['b.ts'])
    // Drawn again with the same value: it stays where the user scrolled.
    show(files('b.ts 1'))
    expect(scrolled).toEqual(['b.ts'])
    show(files('b.ts 2'))
    expect(scrolled).toEqual(['b.ts', 'b.ts'])
  } finally {
    HTMLElement.prototype.scrollIntoView = original
  }
})
