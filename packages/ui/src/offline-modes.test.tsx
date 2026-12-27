// @vitest-environment jsdom
// A message held while the computer is offline goes in the mode picked when it was sent (Plan first), and only that one:
// the real message box and outbox, with the real core getting what they send.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import type { EngineEvent, Extension } from '@kothar/extension-api'
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { openCore } from '../../core/src/core.ts'
import { Chat, QueuedMessages } from './chat.tsx'
import { knownCommands } from './chat/composer.tsx'
import { createOutbox, outbox } from './chat/outbox.ts'
import type { State } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const PLAN = 'plan\nplan'
const plan: Extension = {
  id: 'plan',
  name: 'Plan',
  description: '',
  enabledByDefault: true,
  composerToggles: [{ id: 'plan', label: 'Plan first' }],
  turnOptions: (chat, { host }) => (host.toggled(chat.id, 'plan') ? { readOnly: true } : undefined),
}

let root: Root
let host: HTMLDivElement
const cleanups: (() => unknown)[] = []
beforeAll(() => Promise.all([QueuedMessages.late.start(), knownCommands.start()]))
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  HTMLElement.prototype.scrollTo = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  act(() => root.unmount())
  host.remove()
  for (const held of outbox.all()) outbox.drop(held.id)
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A chat in the window, offline but still talking to its core. */
async function offline() {
  let emit: (event: EngineEvent) => void = () => {}
  const readOnly: boolean[] = []
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-offline-modes-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const core = openCore({
    garage,
    defaultEngine: 'fake',
    machine: sandboxingMachine,
    extensions: [plan],
    adapters: [{
      id: 'fake',
      detect: async () => ({ installed: true, signedIn: true }),
      start(_machine, options, sessionEmit) {
        emit = sessionEmit
        readOnly.push(options.readOnly === true)
        return { prompt: () => emit({ type: 'turn.started' }), interrupt() {}, respond() {}, close() {} }
      },
    }],
  })
  cleanups.push(() => core.close(true))
  let extensionUi: State['extensionUi']
  const heard: CoreMessage[] = []
  const hear = (m: CoreMessage) => {
    heard.push(m)
    if (m.type === 'chat.extensions') extensionUi = m
  }
  core.onMessage(hear)
  // What the core throws goes to its window as an error (server.ts).
  const refused = (error: unknown) => heard.push({ type: 'error', message: String(error) })
  const send = (m: ClientMessage) => {
    try {
      void Promise.resolve(core.handle(m, hear)).catch(refused)
    } catch (error) {
      refused(error)
    }
  }
  send({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  send({ type: 'workFolder.set', path: join(garage, 'work') })
  send({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  send({ type: 'context.get', chatId })
  await until(() => extensionUi !== undefined)
  const draw = ({ stale = false, connected = true } = {}) =>
    act(() => {
      const chat = { id: chatId, name: 'Space', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle' as const, items: [], draft: '', queue: [] }
      root.render(
        <LazyMotion features={domAnimation} strict>
          <MotionConfig transition={{ duration: 0 }}>
            <Tooltip.Provider delayDuration={0}>
              <Chat
                chat={chat}
                chats={[chat]}
                engines={[{ id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true }]}
                connected={connected}
                send={send}
                openSettings={() => {}}
                sidebarOpen
                toggleSidebar={() => {}}
                contextOpen={false}
                contextOverlay={false}
                toggleContext={() => {}}
                columnPx={720}
                notify={() => {}}
                workFolder={{ defaultPath: '/work', canSandbox: true }}
                extensionUi={extensionUi && { ...extensionUi, ...(stale && { stale: true as const }) }}
              />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      )
    })
  const says = (on: boolean) => until(() => extensionUi?.toggles?.[0]?.on === on)
  const pick = async () => {
    send({ type: 'extension.toggle', chatId, extension: 'plan', toggle: 'plan', on: true })
    await says(true)
    draw()
  }
  const picked = () => host.querySelector('[data-mode-picker]')!.getAttribute('data-mode-picker')
  const write = (text: string) => {
    const box = host.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text)
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    return box
  }
  const type = async (text: string, left = false) => {
    const box = write(text)
    act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    await says(left)
    draw()
  }
  /** Back online: what each message sent then ran in, turn after turn. */
  const ran = async (count: number, box = outbox, answers = false) => {
    act(() => box.flush((m) => (send(m), true), answers))
    for (const m of heard) if (m.type === 'chat.accepted') box.drop(m.id)
    for (let turn = 1; turn <= count; turn++) {
      await until(() => readOnly.length === turn)
      emit({ type: 'turn.completed' })
    }
    await until(() => core.chats().find((c) => c.id === chatId)!.status === 'idle')
    const { entries } = core.chats().find((c) => c.id === chatId)!
    return { readOnly, logged: entries.flatMap((e) => (e.type === 'user.message' ? [[e.text, e.modes]] : [])) }
  }
  draw()
  return { chatId, send, heard, draw, pick, picked, says, write, type, ran }
}

test('Plan first picked for both: both are read only, and sending each turns it off in the picker', async () => {
  const t = await offline()
  for (const text of ['one', 'two']) {
    await t.pick()
    expect(t.picked()).toBe(PLAN)
    await t.type(text)
    expect(t.picked()).toBe('')
  }
  expect(await t.ran(2)).toEqual({ readOnly: [true, true], logged: [['one', [PLAN]], ['two', [PLAN]]] })
})

test.each([[true, false], [false, true]])('one sent with Plan first %s, the next with it %s: each goes as it was sent', async (first, second) => {
  const t = await offline()
  if (first) await t.pick()
  await t.type('one')
  if (second) await t.pick()
  await t.type('two')
  expect(await t.ran(2)).toEqual({ readOnly: [first, second], logged: [['one', first ? [PLAN] : undefined], ['two', second ? [PLAN] : undefined]] })
})

test('a mode picked after a plain message was sent is not taken by it, and stays picked', async () => {
  const t = await offline()
  await t.type('plain')
  await t.pick()
  expect((await t.ran(1)).readOnly).toEqual([false])
  t.draw()
  expect(t.picked()).toBe(PLAN)
})

test('the mode is still with it after a reload', async () => {
  const t = await offline()
  await t.pick()
  await t.type('planned')
  expect((await t.ran(1, createOutbox(() => sessionStorage, undefined))).readOnly).toEqual([true])
})

test.each([
  [['one', '/plan fix it'], [['one', undefined], ['fix it', [PLAN]]]],
  [['/plan fix it', 'next'], [['fix it', [PLAN]], ['next', undefined]]],
])('/plan with a message goes in Plan first with one Enter, and only it does: %j', async (texts, logged) => {
  const t = await offline()
  for (const text of texts) await t.type(text)
  expect(t.picked()).toBe('')
  expect(await t.ran(2)).toEqual({ readOnly: logged.map(([, modes]) => !!modes), logged })
})

test('/plan with a message uses up a Plan first already picked', async () => {
  const t = await offline()
  await t.pick()
  await t.type('/plan fix it')
  await t.type('next')
  expect(await t.ran(2)).toEqual({ readOnly: [true, false], logged: [['fix it', [PLAN]], ['next', undefined]] })
})

const takeBack = () => host.querySelector<HTMLButtonElement>('button[aria-label="Take back"]')!
const box = () => host.querySelector<HTMLTextAreaElement>('[data-composer] textarea')!.value

test('× puts it back in the box with its mode on again, once the core can hear of it', async () => {
  const t = await offline()
  await t.pick()
  await t.type('planned')
  t.draw({ connected: false })
  expect(takeBack().disabled).toBe(true)
  t.draw()
  await act(async () => takeBack().click())
  await t.says(true)
  t.draw()
  expect([box(), t.picked()]).toEqual(['planned', PLAN])
  expect(outbox.all()).toEqual([])
})

test('taken back while the box holds something, it is set aside with its mode, and the next message goes in none', async () => {
  const t = await offline()
  await t.pick()
  await t.type('planned')
  t.write('typed since')
  await act(async () => takeBack().click())
  t.draw()
  expect([box(), t.picked()]).toEqual(['typed since', ''])
  await t.type('typed since')
  expect(await t.ran(1)).toEqual({ readOnly: [false], logged: [['typed since', undefined]] })
})

test('while the picker still shows another chat’s modes, none of those are held with the message', async () => {
  const t = await offline()
  await t.pick()
  t.draw({ stale: true })
  await t.type('soon', true)
  expect(outbox.all().map((h) => 'modes' in h.message)).toEqual([false])
})

describe('the connection dropping before the core answers', () => {
  const planned = { type: 'chat.send', text: 'planned', draft: true, id: 'p1' } as const

  test.each([[false], [true]])('Plan first, the core having taken it already: %s. It runs once, read only, and Plan first is off after', async (arrived) => {
    const t = await offline()
    await t.pick()
    const box = createOutbox(() => undefined, undefined)
    const message = { ...planned, chatId: t.chatId }
    box.track(message, [PLAN])
    if (arrived) t.send(message)
    box.land()
    expect(await t.ran(1, box, true)).toEqual({ readOnly: [true], logged: [['planned', [PLAN]]] })
    await t.says(false)
    expect(box.all()).toEqual([])
  })

  test('its mode’s extension turned off meanwhile: it comes back rather than run and edit', async () => {
    const t = await offline()
    await t.pick()
    const box = createOutbox(() => undefined, undefined)
    box.track({ ...planned, chatId: t.chatId }, [PLAN])
    box.land()
    t.send({ type: 'extension.setEnabled', extensionId: 'plan', enabled: false })
    expect(await t.ran(0, box, true)).toEqual({ readOnly: [], logged: [] })
    expect(t.heard).toContainEqual(expect.objectContaining({ type: 'chat.refused', id: 'p1', text: 'planned', modes: [PLAN] }))
  })
})
