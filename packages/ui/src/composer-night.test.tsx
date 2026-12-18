// @vitest-environment jsdom
// The message box after tonight's UI review: plain words while a turn runs, and the header leaving Allow all to the
// box's shield.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ChatStatus, WorkFolder } from '@kothar/core/shared'
import { briefPlaceholder, composerWords } from './chat/composer.tsx'
import { ChatHeader } from './chat/header.tsx'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

test('no placeholder or Send hint says "steer": what you type is added to this turn, in plain words', () => {
  const states: ChatStatus[] = ['running', 'waiting', 'stopping']
  for (const status of states)
    for (const steers of [true, false])
      for (const questionWaits of [true, false]) {
        const words = composerWords({ status, steers, questionWaits })
        expect(`${words.placeholder} ${words.hint}`, `${status} ${steers} ${questionWaits}`).not.toMatch(/steer/i)
      }
  expect(composerWords({ status: 'running', steers: true, questionWaits: false }).placeholder).toBe('Working… Type to add to this turn')
  expect(composerWords({ status: 'running', steers: true, questionWaits: true }).placeholder).toBe('Answer above, or type to add to this turn')
  // Narrow: what to do, without when.
  expect(briefPlaceholder('Working… Type to add to this turn')).toBe('Working… Type to add')
})

const workFolder: WorkFolder = { defaultPath: '/w', canSandbox: true }
const space = { id: 's', name: 'Storefront', folders: [], files: [], engine: 'fake', status: 'idle', items: [], draft: '', queue: [], allowAll: true } as unknown as ChatView

function header(shieldShown?: boolean) {
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ChatHeader
          chat={space}
          line={[space]}
          workFolder={workFolder}
          engineOff={false}
          send={() => {}}
          openSettings={() => {}}
          sidebarOpen
          toggleSidebar={() => {}}
          contextOpen={false}
          toggleContext={() => {}}
          shieldShown={shieldShown}
        />
      </Tooltip.Provider>,
    ),
  )
  return host.querySelector('header button[aria-label="Allow all is on: change permissions"]')
}

test('Allow all is said once: by the message box’s shield, and by the header only when there’s no box', () => {
  expect(header(true)).toBeNull()
  expect(header(false)).not.toBeNull()
})

test('the chat passes the header whether its box (and so its shield) is on screen', () => {
  const chat = readFileSync(join(import.meta.dirname, 'chat.tsx'), 'utf8')
  expect(chat).toContain('shieldShown={!showEngineNote && !viewOnly}')
  expect(chat).toContain('{!showEngineNote && !viewOnly && (\n            <Composer')
})
