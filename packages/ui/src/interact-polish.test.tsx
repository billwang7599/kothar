// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './markdown.tsx'
import { composerWords } from './chat/composer.tsx'
import {
  goToReplyActions,
  OUTCOME_MS,
  ReplyActionsScope,
  replyMessage,
  replyOutcome,
  tickedMessage,
  type ReplyOutcome,
} from './chat/reply-actions.tsx'
import { bindings, shortcutActions } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  host.setAttribute('data-chat-pane', '')
  document.body.append(host)
  root = createRoot(host)
  HTMLElement.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const shell = 'Run the tests:\n\n```sh\nnpm test\n```'
const tasks = 'Want me to also:\n\n- [ ] Add a changelog entry\n- [ ] Tag the release'

function render(replies: { text: string; latest?: boolean }[], outcome: ReplyOutcome = 'Sent') {
  const sent: string[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        {replies.map((r, i) => (
          <ReplyActionsScope key={i} canSend latest={r.latest ?? false} sendText={(t) => (sent.push(t), outcome)}>
            <Markdown className="assistant" text={r.text} />
          </ReplyActionsScope>
        ))}
      </Tooltip.Provider>,
    ),
  )
  return sent
}
const runButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Ask the agent to run this"]')!
const box = (task: string) => host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${task}"]`)!
const statuses = () => [...host.querySelectorAll('[role="status"]')].map((s) => s.textContent).filter(Boolean)
const ctrlEnter = (el: HTMLElement) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true })))

describe('what Run and ticks did', () => {
  it('names the outcome from the chat as it is when the message goes', () => {
    expect(replyOutcome({ id: 'c', status: 'idle', steers: true })).toBe('Sent')
    expect(replyOutcome({ id: 'c', status: 'running', steers: true })).toBe('Steered')
    expect(replyOutcome({ id: 'c', status: 'waiting', steers: true })).toBe('Steered')
    expect(replyOutcome({ id: 'c', status: 'running' })).toBe('Queued')
    expect(replyOutcome({ id: 'c', status: 'stopping', steers: true })).toBe('Queued')
  })

  it('never asks to steer into a turn that is stopping', () => {
    expect(replyMessage({ id: 'c', status: 'stopping', steers: true }, 'x')).toEqual({ type: 'chat.send', chatId: 'c', text: 'x' })
    expect(replyMessage({ id: 'c', status: 'running', steers: true }, 'x')).toMatchObject({ steer: true })
  })

  it('shows on the Run button for a moment, then goes back to the icon', () => {
    vi.useFakeTimers()
    render([{ text: shell }], 'Steered')
    act(() => runButton().click())
    expect(runButton().textContent).toBe('Steered')
    expect(statuses()).toContain('Steered')
    act(() => void vi.advanceTimersByTime(OUTCOME_MS))
    expect(runButton().textContent).toBe('')
    expect(runButton().querySelector('svg')).not.toBeNull()
  })

  it('shows under the reply after the ticked tasks are sent', () => {
    vi.useFakeTimers()
    const sent = render([{ text: tasks, latest: true }])
    act(() => box('Tag the release').click())
    act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reply with 1 ticked')!.click())
    expect(sent).toEqual([tickedMessage(['Tag the release'])])
    expect(host.querySelector('[data-reply-outcome]')!.textContent).toBe('Sent')
    act(() => void vi.advanceTimersByTime(OUTCOME_MS))
    expect(host.querySelector('[data-reply-outcome]')!.textContent).toBe('')
  })
})

describe('keys for Run and ticks', () => {
  it('⌘↩ on a task sends the ticked tasks, or that one when none is ticked', () => {
    const sent = render([{ text: tasks, latest: true }])
    ctrlEnter(box('Add a changelog entry'))
    expect(sent).toEqual([tickedMessage(['Add a changelog entry'])])
    act(() => box('Tag the release').click())
    ctrlEnter(box('Add a changelog entry'))
    expect(sent.at(-1)).toBe(tickedMessage(['Tag the release']))
  })

  it('has a remappable key that moves focus to the newest reply’s first Run button or task', () => {
    const action = shortcutActions().find((a) => a.id === 'replyActions')
    expect(action?.defaultKeys).toBeTruthy()
    expect(bindings().replyActions).toBe(action?.defaultKeys)
    render([{ text: shell }, { text: `${shell}\n\n${tasks}`, latest: true }])
    goToReplyActions()
    const runs = host.querySelectorAll('button[aria-label="Ask the agent to run this"]')
    expect(runs).toHaveLength(2)
    expect(document.activeElement).toBe(runs[1])
  })

  it('lands on the latest reply’s task when it has no shell block, and does nothing with no actions', () => {
    render([{ text: shell }, { text: tasks, latest: true }])
    goToReplyActions()
    expect(document.activeElement).toBe(box('Add a changelog entry'))
    render([{ text: 'Done.' }])
    const before = document.activeElement
    goToReplyActions()
    expect(document.activeElement).toBe(before)
  })
})

describe('the composer while a card waits', () => {
  it('says the turn is paused instead of offering to queue for after it', () => {
    expect(composerWords({ status: 'waiting', steers: true, questionWaits: false }, true).teach).toBe(
      'The turn is paused until you answer the card above',
    )
    expect(composerWords({ status: 'running', steers: true, questionWaits: true }, true).teach).toBe(
      'The turn is paused until you answer the question above',
    )
  })

  it('keeps the steering, queueing and idle lines as they were', () => {
    expect(composerWords({ status: 'running', steers: true, questionWaits: false }, true).teach).toBe('⌥↩︎ to queue it for after this turn instead')
    expect(composerWords({ status: 'waiting', steers: false, questionWaits: false }, true).teach).toBe('⌘↩︎ to interrupt and send instead')
    expect(composerWords({ status: 'waiting', steers: true, questionWaits: false, queued: 1 }).teach).toBe(
      "Enter in the empty box stops the turn and sends what's queued",
    )
    expect(composerWords({ status: 'idle', steers: true, questionWaits: false }).teach).toBeUndefined()
  })
})
