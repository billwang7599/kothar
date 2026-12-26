// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ClientMessage, ContextItem, WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { ALLOW_ALL_ON, EDIT_IN_PLACE_WARNING, FolderModeRow } from './context-panel.tsx'
import { PermissionsPage } from './settings/work-folder.tsx'
import type { PageProps } from './settings/types.ts'
import { PermissionPrompt } from './chat/permission.tsx'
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
})

const workFolder: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }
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

const settings = (folder: WorkFolder, sent: ClientMessage[]) =>
  show(<PermissionsPage {...({ workFolder: folder, connected: true, send: (m: ClientMessage) => sent.push(m) } as unknown as PageProps)} />)

const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const buttonIn = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement
const settle = () => act(async () => {})

test('Settings asks before Allow all turns on, starting on Cancel, and Cancel leaves it off', async () => {
  const sent: ClientMessage[] = []
  settings(workFolder, sent)
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow all"]')!.click())
  expect(confirmDialog()!.textContent).toContain('Allow everything for every space and subagent?')
  expect(document.activeElement?.textContent).toBe('Cancel')
  act(() => buttonIn(confirmDialog()!, 'Cancel').click())
  await settle()
  expect(sent).toEqual([])
})

test('Settings turns Allow all on once the confirm says yes, and off without asking', async () => {
  const sent: ClientMessage[] = []
  settings(workFolder, sent)
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow all"]')!.click())
  act(() => buttonIn(confirmDialog()!, 'Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'permission.setDefault', name: 'allowAll', enabled: true }])
  // On the built-in Allow all, turning it off never asks: it saves a Custom copy without it, which becomes the default.
  sent.length = 0
  settings({ ...workFolder, allowAll: true }, sent)
  expect(container.textContent).toContain(ALLOW_ALL_ON)
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow all"]')!.click())
  await settle()
  expect(confirmDialog()).toBeNull()
  const saved = sent[0] as Extract<ClientMessage, { type: 'profiles.set' }>
  expect(saved.profiles[0]).toMatchObject({ name: 'Custom', switches: { allowAll: false } })
  expect(sent[1]).toEqual({ type: 'profiles.setDefault', profile: saved.profiles[0]!.id })
})

test('Settings shows Allow all as the last switch, below the ones it overrides', () => {
  settings(workFolder, [])
  // The profile's switches. Spaces can see each other isn't one: it has a section of its own below the profiles.
  const labels = [...container.querySelectorAll('[role="switch"]')]
    .map((el) => el.getAttribute('aria-label'))
    .filter((label) => label !== 'Spaces can see each other')
  expect(labels.at(-1)).toBe('Allow all')
  expect(container.querySelector('section[aria-label="Skip every check"]')).toBeNull()
})

test('an approval card shows Deny as a default button, not a red one', () => {
  const permission: Permission = { requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }
  show(<PermissionPrompt permission={permission} chat={chat} connected send={() => {}} />)
  expect(buttonIn(container, 'Approve').className).toContain('bg-accent')
  expect(buttonIn(container, 'Deny').className).not.toContain('text-red')
})

test('a plain folder on Edit in place warns inline that its edits can’t be undone', () => {
  const item = { path: '/projects/assets' } as ContextItem
  const row = (mode: 'edit' | 'copy' | 'readOnly', blocked?: string) =>
    show(<FolderModeRow item={{ ...item, ...(blocked && { blocked }) }} mode={mode} chatId="c1" disabled={false} send={() => {}} />)
  row('edit')
  expect(container.textContent).toContain(EDIT_IN_PLACE_WARNING)
  row('copy')
  expect(container.textContent).not.toContain(EDIT_IN_PLACE_WARNING)
  row('edit', 'it’s inside the garage')
  expect(container.textContent).not.toContain(EDIT_IN_PLACE_WARNING)
})

const asking = (command: string, more: Partial<Permission> = {}) => {
  const permission: Permission = { requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: command, command, input: { command }, outcome: 'pending', ...more }
  show(<PermissionPrompt permission={permission} chat={chat} connected send={() => {}} />)
  return container.querySelector<HTMLElement>('[data-command]')
}

test('a long or many-line command is shown whole in a block of its own, breaking only between words', () => {
  const long = 'git push origin main --force-with-lease && curl -X POST https://deploy.example.com/hooks -H "Authorization: $TOKEN"'
  const block = asking(long)!
  expect(block.textContent).toBe(long)
  // Each word a browser could break inside (after its hyphen, say) holds together: a box of its own.
  const words = [...block.querySelectorAll('span')]
  expect(words.map((w) => w.textContent)).toEqual(expect.arrayContaining(['--force-with-lease', '-X', '-H', 'https://deploy.example.com/hooks']))
  expect(words.every((w) => w.classList.contains('inline-block') && !/\s/.test(w.textContent!))).toBe(true)
  // Nothing cuts, fades or folds it.
  expect(block.className).not.toMatch(/truncate|line-clamp|overflow|max-h|edge-fade/)
  expect(container.querySelector('[data-request]')!.textContent).toContain('Run in Payments API')

  // Several lines, indents, right-to-left text and characters that don't show: every one is still there.
  const lines = 'echo "\u05E9\u05DC\u05D5\u05DD" > a.txt\n  rm -rf \u202Etxt.exe\u202C\t./build\u200B-old\u00A0x'
  // (A hidden character that turns text around is shown by its code too, which isn't part of the text.)
  expect(asking(lines)!.textContent!.replace(/U\+20[0-9A-F]{2}/g, '')).toBe(lines)
  // Right-to-left words keep to one run of text, so a phrase of them reads in its own order.
  const command = 'echo "\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD" && rm \u202Etxt.exe -rf ./build-old --no-preserve-root --verbose'
  const held = [...asking(command)!.querySelectorAll(':scope > span')]
  expect(held.map((w) => w.textContent)).toEqual(['&&', '\u202EU+202Etxt.exe', '-rf', './build-old', '--no-preserve-root', '--verbose'])
})

test('a short command stays in the sentence', () => {
  expect(asking('npm run build')).toBeNull()
  expect(container.querySelector('code')!.textContent).toBe('npm run build')
  expect(container.querySelector('[data-request]')!.textContent).toContain('Run npm run build in Payments API')
})

describe('an approval with a hidden character that turns text around', () => {
  const marksIn = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>('[data-hidden-character]')]

  test.each(['\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069', '\u200E', '\u200F', '\u061C'])('a short command shows %j by its code, in a block', (hidden) => {
    const block = asking(`rm ${hidden}txt.exe`)!
    expect(block).not.toBeNull()
    const [mark] = marksIn(block)
    const code = `U+${hidden.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
    expect(mark!.textContent).toBe(`${hidden}${code}`)
    // It turns nothing but itself: it's isolated, so the words after it read as they run.
    expect(mark!.querySelector('bdi')!.textContent).toBe(hidden)
    // Without the code, which copying leaves out, the text is the command's exactly.
    expect(block.textContent!.replace(code, '')).toBe(`rm ${hidden}txt.exe`)
    // Full input shows it too.
    expect(marksIn(container.querySelector('details')!)).toHaveLength(1)
  })

  test('a path with one gets the block too', () => {
    const path = '/tmp/a\u202Egnp.sh'
    expect(asking('', { name: 'Edit', toolKind: 'edit', summary: path, path, command: undefined })?.textContent).toContain('U+202E')
  })

  test('ordinary Arabic and Hebrew stay in the sentence, as one run of text', () => {
    for (const command of ['echo "שלום עולם"', 'echo "مرحبا بالعالم"']) {
      expect(asking(command)).toBeNull()
      expect(container.querySelector('code')!.textContent).toBe(command)
      expect(marksIn(container)).toEqual([])
    }
  })
})
