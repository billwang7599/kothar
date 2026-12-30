// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ChatWait, ClientMessage } from '@kothar/core/shared'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Waits } from './chat/above-composer.tsx'
import { PermissionPrompt } from './chat/permission.tsx'
import { ConfirmDialog, escapeClaimed, resetControlsForTests } from './controls.tsx'
import { ExtensionViewer } from './extension-view.tsx'
import type { ChatView, Permission } from './state.ts'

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
  act(() => resetControlsForTests())
})

const chat: ChatView = {
  id: 'c1',
  name: 'Payments API',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'waiting',
  items: [],
  draft: '',
  queue: [],
}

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

const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const button = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement
const settle = () => act(async () => {})
const red = (b: HTMLButtonElement) => b.className.includes('enabled:text-red')
const primary = (b: HTMLButtonElement) => b.className.includes('enabled:bg-accent')

describe("an ask's own buttons", () => {
  const ask = (buttons: Permission['buttons'], summary = 'the secret') => {
    const permission: Permission = {
      requestId: 'r1',
      name: 'Forget 2 messages',
      toolKind: 'other',
      summary,
      input: {},
      outcome: 'pending',
      buttons,
    }
    show(<PermissionPrompt permission={permission} chat={chat} connected send={() => {}} />)
  }

  test('with danger, the yes is red and Cancel a default button', () => {
    ask({ allow: 'Forget', deny: 'Cancel', danger: true })
    expect(red(button(container, 'Forget'))).toBe(true)
    expect(red(button(container, 'Cancel')) || primary(button(container, 'Cancel'))).toBe(false)
  })

  test('without danger, the yes is the primary button, never red, and Cancel a default button', () => {
    ask({ allow: 'Merge', deny: 'Cancel' })
    expect(primary(button(container, 'Merge'))).toBe(true)
    expect(red(button(container, 'Merge'))).toBe(false)
    expect(red(button(container, 'Cancel')) || primary(button(container, 'Cancel'))).toBe(false)
  })

  test('a long summary scrolls in its box, by keyboard too, so its start stays in view with the buttons; a short one has no box to scroll', () => {
    const box = () => container.querySelector<HTMLElement>('pre')!
    const text = `Folders it can work in:\n/etc\n\nFirst message:\n${'Be helpful.\n'.repeat(60)}`
    ask({ allow: 'Make space', deny: 'Don’t make it' }, text)
    expect(box().textContent).toBe(text)
    expect(box().className).toContain('max-h-320 overflow-y-auto')
    expect(box().tabIndex).toBe(0)
    ask({ allow: 'Make space', deny: 'Don’t make it' }, 'No folders or files.')
    expect(box().className).not.toContain('overflow')
    expect(box().tabIndex).toBe(-1)
  })
})

describe("a wait's button with confirm", () => {
  const wait: ChatWait = {
    extension: 'plan',
    text: 'Plan ready. Approve it?',
    buttons: [
      { id: 'approve', label: 'Approve', primary: true, closes: true },
      { id: 'cancel', label: 'Cancel', closes: true, confirm: { text: 'Cancel this plan?', ok: 'Cancel plan', danger: true } },
    ],
  }
  const bar = (sent: ClientMessage[]) =>
    show(<Waits chat={chat} waits={[{ chat, wait }]} connected send={(m: ClientMessage) => sent.push(m)} />)
  const barButton = (name: string) => button(container.querySelector('[aria-label="Waiting for you"]')!, name)

  test('asks first, starting on the way back out, and answers the wait only on OK', async () => {
    const sent: ClientMessage[] = []
    bar(sent)
    act(() => barButton('Cancel').click())
    expect(dialog()!.textContent).toContain('Cancel this plan?')
    expect(document.activeElement?.textContent).toBe('Go back')
    expect(sent).toEqual([])
    act(() => button(dialog()!, 'Cancel plan').click())
    await settle()
    expect(sent).toEqual([{ type: 'extension.wait.answer', chatId: 'c1', extension: 'plan', button: 'cancel' }])
    expect(container.querySelector('[aria-label="Waiting for you"]')).toBeNull()
  })

  test("when the answer is Cancel plan, the way out says Go back, so no two buttons both say Cancel", () => {
    bar([])
    act(() => barButton('Cancel').click())
    const labels = [...dialog()!.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toEqual(['Go back', 'Cancel plan'])
  })

  test("the confirm's Go back leaves the bar as it was, closing button included", async () => {
    const sent: ClientMessage[] = []
    bar(sent)
    act(() => barButton('Cancel').click())
    act(() => button(dialog()!, 'Go back').click())
    await settle()
    expect(dialog()).toBeNull()
    expect(sent).toEqual([])
    expect(barButton('Cancel')).toBeTruthy()
  })

  test('Esc on the confirm leaves the bar too', async () => {
    const sent: ClientMessage[] = []
    bar(sent)
    act(() => barButton('Cancel').click())
    act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await settle()
    expect(dialog()).toBeNull()
    expect(sent).toEqual([])
    expect(barButton('Approve')).toBeTruthy()
  })

  test('a button without confirm answers at once', async () => {
    const sent: ClientMessage[] = []
    bar(sent)
    act(() => barButton('Approve').click())
    await settle()
    expect(dialog()).toBeNull()
    expect(sent).toMatchObject([{ button: 'approve' }])
  })
})

describe("a form's Back with confirm", () => {
  const form: ExtensionView = {
    type: 'form',
    key: 'plan',
    fields: [{ name: 'goal', label: 'Goal', value: 'Add dark mode', rows: 2 }],
    submit: { label: 'Save', action: 'save' },
    cancel: {
      label: 'Back',
      action: { name: 'stopEditing' },
      confirm: { text: 'Discard your changes?', ok: 'Discard', danger: true },
    },
  }
  const render = (acted: ExtensionAction[]) => show(<ExtensionViewer view={form} act={(action) => acted.push(action)} />)
  const type = (text: string) => {
    const box = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Goal"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(box, text)
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    return box
  }

  test('acts at once while nothing was typed', async () => {
    const acted: ExtensionAction[] = []
    render(acted)
    act(() => button(container, 'Back').click())
    await settle()
    expect(dialog()).toBeNull()
    expect(acted).toEqual([{ name: 'stopEditing' }])
  })

  test('acts at once when what was typed is back to the starting value', async () => {
    const acted: ExtensionAction[] = []
    render(acted)
    type('Add light mode')
    type('Add dark mode')
    act(() => button(container, 'Back').click())
    await settle()
    expect(acted).toEqual([{ name: 'stopEditing' }])
  })

  test('asks once a field changed, keeps the typing on Cancel, and goes back on Discard', async () => {
    const acted: ExtensionAction[] = []
    render(acted)
    const box = type('Add dark mode and a toggle')
    act(() => button(container, 'Back').click())
    expect(dialog()!.textContent).toContain('Discard your changes?')
    act(() => button(dialog()!, 'Cancel').click())
    await settle()
    expect(acted).toEqual([])
    expect(box.value).toBe('Add dark mode and a toggle')
    act(() => button(container, 'Back').click())
    act(() => button(dialog()!, 'Discard').click())
    await settle()
    expect(acted).toEqual([{ name: 'stopEditing' }])
  })

  test('Esc in the form asks the same question', async () => {
    const acted: ExtensionAction[] = []
    render(acted)
    const box = type('Add dark mode and a toggle')
    box.focus()
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    Object.defineProperty(esc, 'target', { value: box })
    act(() => void escapeClaimed(esc))
    expect(dialog()!.textContent).toContain('Discard your changes?')
    act(() => button(dialog()!, 'Discard').click())
    await settle()
    expect(acted).toEqual([{ name: 'stopEditing' }])
  })
})
