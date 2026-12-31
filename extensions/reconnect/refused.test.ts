// A resume Kothar refuses (host.continue throws: the engine was turned off meanwhile): the transcript never says the
// chat continued. Pressed by the user, the pause stays for another press; at its time, with nobody there, it ends.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExtensionContext, ExtensionWait } from '@kothar/extension-api'
import { createReconnect, LIMIT_FILE } from './index.ts'

const START = Date.parse('2026-12-19T06:15:00Z')
const RESET = '2026-12-19T07:30:00Z'
const OFF = 'Fake is off. Turn it on in Settings.'

beforeEach(() => vi.useFakeTimers({ now: START }))
afterEach(() => vi.useRealTimers())

// One held chat behind the public host: what Reconnect does to it, in order.
function start(errorKind: 'rate_limit' | 'overloaded' = 'rate_limit') {
  const happened: string[] = []
  const files = new Map<string, string>()
  const state = { status: 'waiting', refuse: true }
  const chat = { id: 'c', engine: 'fake' }
  let wait: ExtensionWait | undefined
  const extension = createReconnect({ limitMarginMs: 0 })
  const release = () => {
    state.status = 'idle'
    wait = undefined
    extension.onStatusChanged!(chat as never, 'idle', context)
  }
  const host = {
    chat: () => ({ ...chat, status: state.status }),
    storage: { read: (name: string) => files.get(name), write: (name: string, text: string) => void files.set(name, text), remove: (name: string) => void files.delete(name) },
    time: { reset: () => 'at 7:30 AM', span: () => '5s' },
    wait: (_id: string, shown: ExtensionWait) => void (wait = shown),
    endWait() {
      happened.push('ended')
      release()
    },
    continue() {
      if (state.refuse) throw new Error(OFF)
      happened.push('continued')
      release()
    },
    note: (_id: string, text: string) => void happened.push(`note: ${text}`),
    notify: ({ title }: { title: string }) => void happened.push(`notify: ${title}`),
    error: (text: string) => void happened.push(`error: ${text}`),
  }
  const context = { host, values: {} } as unknown as ExtensionContext
  extension.onTurnCompleted!({ chat, error: 'x', errorKind, resetsAt: RESET, text: '', tools: [], files: [] } as never, context)
  happened.length = 0
  const press = () => extension.onWaitAction!(chat as never, { button: 'now' }, context)
  return { happened, state, press, saved: () => files.has(LIMIT_FILE), wait: () => wait }
}

it('Resume now that is refused keeps the pause, says nothing in the chat, and works when pressed again', () => {
  const t = start()
  expect(t.press).toThrow(OFF)
  expect(t.happened).toEqual([])
  expect(t.saved()).toBe(true)
  expect(t.wait()?.text).toContain('Paused for usage limit')

  t.state.refuse = false
  t.press()
  expect(t.happened).toEqual(['continued', 'note: Usage limit reset, continued'])
  expect(t.saved()).toBe(false)
})

it('a pause whose Resume now was refused still resumes at its time', () => {
  const t = start()
  expect(t.press).toThrow(OFF)
  t.state.refuse = false
  vi.setSystemTime(Date.parse(RESET))
  vi.runOnlyPendingTimers()
  expect(t.happened).toEqual(['continued', 'note: Usage limit reset, continued'])
})

it('refused at its time, a pause for a limit ends with why, so a lead hears and queued messages go', () => {
  const t = start()
  vi.setSystemTime(Date.parse(RESET))
  vi.runOnlyPendingTimers()
  expect(t.happened).toEqual([`note: Couldn’t continue: ${OFF}`, 'notify: Couldn’t carry on', 'ended'])
  expect(t.saved()).toBe(false)
})

it('so does a wait for the engine’s service', () => {
  const t = start('overloaded')
  vi.runOnlyPendingTimers()
  expect(t.happened).toEqual([`note: Couldn’t continue: ${OFF}`, 'notify: Couldn’t carry on', 'ended'])
})
