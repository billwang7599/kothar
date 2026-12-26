// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ExtensionAction, ExtensionSetting, ExtensionView } from '@kothar/extension-api'
import { ConfirmDialog } from './controls.tsx'
import { ExtensionViewer, SettingsLinkContext } from './extension-view.tsx'
import { ExtensionSettingRow } from './settings/extensions.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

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

function show(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const settle = () => act(async () => {})
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const button = (scope: ParentNode, name: string) => [...scope.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement

function typeInto(box: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const proto = box instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(box, text)
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const key = (target: Element, name: string) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  act(() => void target.dispatchEvent(event))
  return event
}

describe('an extension setting row', () => {
  const row = (setting: ExtensionSetting, value: string | boolean = '', saved: unknown[] = []) =>
    show(<ExtensionSettingRow setting={setting} value={value} disabled={false} save={(v) => saved.push(v)} />)

  test('a long description keeps its first sentence under its label; the rest is under ⓘ', () => {
    row({
      key: 'cleanup',
      label: 'Remove merged checkouts',
      type: 'boolean',
      default: true,
      description: 'Deletes a space’s checkout and its local branch once merged; never one with uncommitted changes. Checks every hour.',
    })
    const text = container.textContent!
    expect(text).toContain('Deletes a space’s checkout and its local branch once merged; never one with uncommitted changes.')
    expect(text).not.toContain('Checks every hour.')
    expect(container.querySelector('[data-row-more]')).not.toBeNull()
  })

  test('a one-sentence description has no hover', () => {
    row({ key: 'k', label: 'Only in spaces', type: 'boolean', default: true, description: 'Skip Home and workers.' })
    expect(container.textContent).toContain('Skip Home and workers.')
    expect(container.querySelector('[data-hint]')).toBeNull()
  })

  test('a description with a link shows whole, link and all', () => {
    row({ key: 'k', label: 'Key', type: 'text', default: '', rows: 1, description: 'Paste your key. Get one at https://example.com/keys today.' })
    expect(container.textContent).toContain('Paste your key. Get one at')
    expect(container.querySelector('a[href="https://example.com/keys"]')).toBeTruthy()
    expect(container.querySelector('[data-hint]')).toBeNull()
  })

  describe('a text setting with rows: 1', () => {
    const setting: ExtensionSetting = { key: 'catalog', label: 'Catalog address', type: 'text', default: 'https://registry.example/v0', rows: 1 }

    test('is a one-line field, not a text box', () => {
      row(setting, 'https://registry.example/v0')
      expect(container.querySelector('textarea')).toBeNull()
      expect(container.querySelector('input[type="text"]')?.getAttribute('aria-label')).toBe('Catalog address')
    })

    test('saves on Enter', () => {
      const saved: unknown[] = []
      row(setting, 'https://registry.example/v0', saved)
      const box = container.querySelector<HTMLInputElement>('input[type="text"]')!
      typeInto(box, 'https://mcp.internal/v0')
      key(box, 'Enter')
      expect(saved).toEqual(['https://mcp.internal/v0'])
    })

    test('saves on leaving it, and an emptied field goes back to the default', () => {
      const saved: unknown[] = []
      row(setting, 'https://mcp.internal/v0', saved)
      const box = container.querySelector<HTMLInputElement>('input[type="text"]')!
      typeInto(box, 'https://mcp.other/v0')
      act(() => box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
      expect(saved).toEqual(['https://mcp.other/v0'])
      typeInto(box, '')
      act(() => box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
      expect(saved.at(-1)).toBe('')
      expect(box.value).toBe('https://registry.example/v0')
    })

    test('other rows keep the text box', () => {
      row({ ...setting, rows: 3 })
      expect(container.querySelector('textarea')?.getAttribute('rows')).toBe('3')
    })
  })
})

test('a Settings link in a view is a 24 px target', () => {
  const view: ExtensionView = { type: 'link', text: 'Add servers and keys in Settings', url: 'kothar:settings/extension:mcp' }
  show(
    <SettingsLinkContext.Provider value={() => {}}>
      <ExtensionViewer view={view} act={() => {}} />
    </SettingsLinkContext.Provider>,
  )
  expect(button(container, 'Add servers and keys in Settings').className).toContain('min-h-24')
})

describe('Esc in a form outside a dialog', () => {
  const form: ExtensionView = {
    type: 'form',
    key: 'plan',
    fields: [{ name: 'goal', label: 'Goal', value: 'Add dark mode', rows: 2 }],
    submit: { label: 'Save', action: 'save' },
    cancel: { label: 'Back', action: { name: 'stopEditing' }, confirm: { text: 'Discard your changes?', ok: 'Discard', danger: true } },
  }
  const plan: ExtensionView = { type: 'stack', children: [{ type: 'text', text: 'Add dark mode' }, { type: 'button', label: 'Edit', action: { name: 'edit' } }] }

  // A dock whose view goes back to the plan once the form is cancelled, and which narrows on Esc as the real one does.
  function Dock({ acted, narrowed }: { acted: ExtensionAction[]; narrowed: string[] }) {
    const [editing, setEditing] = useState(true)
    return (
      <aside data-dock="plan" onKeyDown={(e) => !e.defaultPrevented && e.key === 'Escape' && narrowed.push('dock')}>
        <ExtensionViewer
          view={editing ? form : plan}
          act={(action) => {
            acted.push(action)
            if (action.name === 'stopEditing') setEditing(false)
          }}
        />
      </aside>
    )
  }

  test('cancels a clean form at once, and the dock keeps its width', async () => {
    const acted: ExtensionAction[] = []
    const narrowed: string[] = []
    show(<Dock acted={acted} narrowed={narrowed} />)
    const box = container.querySelector('textarea')!
    box.focus()
    const event = key(box, 'Escape')
    await settle()
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(acted).toEqual([{ name: 'stopEditing' }])
    expect(event.defaultPrevented).toBe(true)
    expect(narrowed).toEqual([])
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('aside'))
  })

  test('asks first when something was typed, and Cancel keeps the typing', async () => {
    const acted: ExtensionAction[] = []
    show(<Dock acted={acted} narrowed={[]} />)
    const box = container.querySelector('textarea')!
    typeInto(box, 'Add dark mode and a toggle')
    box.focus()
    key(box, 'Escape')
    expect(dialog()!.textContent).toContain('Discard your changes?')
    act(() => button(dialog()!, 'Cancel').click())
    await settle()
    expect(acted).toEqual([])
    expect(box.value).toBe('Add dark mode and a toggle')
    box.focus()
    key(box, 'Escape')
    act(() => button(dialog()!, 'Discard').click())
    await settle()
    expect(acted).toEqual([{ name: 'stopEditing' }])
    await act(() => new Promise((r) => setTimeout(r, 300)))
    expect(document.activeElement).toBe(container.querySelector('aside'))
  })

  test('a window that goes right after a cancel is left alone', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const acted: ExtensionAction[] = []
      show(<Dock acted={acted} narrowed={[]} />)
      const box = container.querySelector('textarea')!
      box.focus()
      key(box, 'Escape')
      expect(acted).toEqual([{ name: 'stopEditing' }])
      act(() => root.render(null))
      vi.stubGlobal('document', undefined)
      expect(() => vi.runAllTimers()).not.toThrow()
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  test('does nothing in a form without cancel', () => {
    const acted: ExtensionAction[] = []
    const narrowed: string[] = []
    show(
      <aside onKeyDown={(e) => !e.defaultPrevented && e.key === 'Escape' && narrowed.push('dock')}>
        <ExtensionViewer view={{ ...form, cancel: undefined }} act={(action) => acted.push(action)} />
      </aside>,
    )
    const event = key(container.querySelector('textarea')!, 'Escape')
    expect(acted).toEqual([])
    expect(event.defaultPrevented).toBe(false)
    expect(narrowed).toEqual(['dock'])
  })
})

describe('Back on a form', () => {
  const rename: ExtensionView = {
    type: 'form',
    key: 'rename',
    fields: [{ name: 'title', label: 'Title', value: 'Release notes' }],
    submit: { label: 'Rename', action: 'rename' },
    cancel: { label: 'Cancel', action: { name: 'renaming', value: false } },
  }

  // A panel whose ⋯ button opens the form, as a note's Rename… does.
  function Panel() {
    const [renaming, setRenaming] = useState(false)
    return (
      <div role="dialog" aria-label="Notes">
        <input aria-label="Search notes" />
        <button type="button" aria-label="More for Release notes" onClick={() => setRenaming(true)}>
          ⋯
        </button>
        {renaming && <ExtensionViewer view={rename} act={(action) => action.name === 'renaming' && setRenaming(false)} />}
      </div>
    )
  }

  test('Cancel on an untouched form gives focus back to what opened it', async () => {
    show(<Panel />)
    const more = container.querySelector<HTMLButtonElement>('[aria-label="More for Release notes"]')!
    more.focus()
    act(() => more.click())
    const cancel = button(container, 'Cancel')
    cancel.focus()
    act(() => cancel.click())
    await settle()
    await act(() => new Promise((r) => setTimeout(r, 300)))
    expect(container.querySelector('form')).toBeNull()
    expect(document.activeElement).toBe(more)
  })
})
