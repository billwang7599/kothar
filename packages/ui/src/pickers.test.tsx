// @vitest-environment jsdom
// The model and mode pickers in the message box: where focus goes after a pick, engines that are off, and why it's grey.
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { until } from '@kothar/core/test-wait'
import type { ComposerToggleInfo } from '@kothar/core/shared'
import { PlusMenu } from './chat/mode-picker.tsx'
import { ModelPicker } from './chat/model-picker.tsx'
import { ModelPickerContext } from './engine-state.tsx'
import { SettingsLinkContext } from './extension-links.ts'
import type { modelMenu } from './state.ts'
import { showInbox } from './inbox-shown.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
// In a chat, not on the Inbox, where a window opens.
beforeEach(() => showInbox(false))
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const show = (node: ReactNode) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))

describe('the pickers in the message box', () => {
  const box = <div data-composer=""><textarea /></div>
  const textarea = () => host.querySelector('textarea')!
  const menu = {
    value: 'claude-code\nopus',
    choices: [
      { engine: 'claude-code', model: 'opus', name: 'Opus', label: 'Opus', group: 'Claude Code' },
      { engine: 'claude-code', model: 'haiku', name: 'Haiku', label: 'Haiku', group: 'Claude Code' },
    ],
    levels: [],
    runnable: true,
  } as unknown as ReturnType<typeof modelMenu>
  const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!
  const openModels = async () => {
    trigger().focus()
    key(trigger(), 'Enter')
    await until(() => !!document.querySelector('[role="option"]'))
  }
  const row = (text: string) => [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent!.replace('✓', '') === text)!
  const picker = (off: string[], { replying = false, setModel = () => {}, openSettings = () => {} }: { replying?: boolean; setModel?: (key?: string) => void; openSettings?: (page: string) => void } = {}) =>
    show(
      <SettingsLinkContext.Provider value={openSettings}>
        <ModelPickerContext.Provider value={{ off, replying }}>
          {box}
          <ModelPicker menu={menu} disabled={replying} setModel={setModel} />
        </ModelPickerContext.Provider>
      </SettingsLinkContext.Provider>,
    )

  test('picking a model puts the cursor in the message box; Escape leaves it on the picker', async () => {
    const picked: (string | undefined)[] = []
    picker([], { setModel: (k) => picked.push(k) })
    await openModels()
    key(row('Haiku'), 'Enter')
    await until(() => document.activeElement === textarea())
    expect(picked).toEqual(['claude-code\nhaiku'])
    await openModels()
    key(document.activeElement!, 'Escape')
    await until(() => document.activeElement === trigger())
  })

  test('picking a mode puts the cursor in the message box', async () => {
    const picked: [string, boolean][] = []
    const modes = [{ extension: 'plan', id: 'plan', label: 'Plan first', on: false }] as unknown as ComposerToggleInfo[]
    show(<>{box}<PlusMenu modes={modes} disabled={false} canAttach attach={() => {}} setMode={(mode, on) => picked.push([mode.id, on])} /></>)
    const button = host.querySelector<HTMLButtonElement>('[data-composer-more]')!
    button.focus()
    key(button, 'Enter')
    await until(() => !!document.querySelector('[data-menu]'))
    act(() => [...document.querySelectorAll<HTMLElement>('[data-mode]')].at(-1)!.click())
    await until(() => document.activeElement === textarea())
    expect(picked).toEqual([['plan', true]])
  })

  test('an engine that is installed but off has a last row that opens Settings › Engines', async () => {
    const opened: string[] = []
    const setModel = vi.fn()
    picker(['Codex'], { setModel, openSettings: (page) => opened.push(page) })
    await openModels()
    expect([...document.querySelectorAll('[role="option"]')].at(-1)!.textContent).toBe('Turn on Codex…')
    key(row('Turn on Codex…'), 'Enter')
    await until(() => opened.length > 0)
    expect(opened).toEqual(['engines'])
    expect(setModel).not.toHaveBeenCalled()
  })

  test('two engines are both named, more are not, and none leaves the menu as it was', async () => {
    for (const [off, last] of [[['Codex', 'OpenCode'], 'Turn on Codex or OpenCode…'], [['Codex', 'OpenCode', 'Goose'], 'Turn on another engine…'], [[], 'Haiku']] as const) {
      picker([...off])
      await openModels()
      expect([...document.querySelectorAll('[role="option"]')].at(-1)!.textContent).toBe(last)
      key(document.activeElement!, 'Escape')
      await until(() => !document.querySelector('[role="option"]'))
    }
  })

  test('greyed while a reply runs, its tooltip says when it can switch', async () => {
    picker([], { replying: true })
    act(() => void trigger().dispatchEvent(new PointerEvent('pointermove', { bubbles: true })))
    await until(() => !!document.querySelector('[role="tooltip"]'))
    expect(document.querySelector('[role="tooltip"]')!.textContent).toBe('You can switch when this reply ends')
  })
})
