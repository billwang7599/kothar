// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Markdown } from '../markdown.tsx'
import { ReplyActionsScope, runMessage, shellCommandOf, tickedMessage } from './reply-actions.tsx'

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

const reply = 'Run the tests:\n\n```sh\nnpm test -- --run\n```\n\nOr in Python:\n\n```python\nprint(1)\n```'
const menu = 'Want me to also:\n\n- [ ] Add a changelog entry\n- [x] Bump the version\n- [ ] Tag the release\n- [ ] Open a PR'

function render(text: string, scope?: { canSend?: boolean; latest?: boolean }) {
  const sent: string[] = []
  const body = <Markdown className="assistant" text={text} />
  act(() =>
    root.render(
      <Tooltip.Provider>
        {scope ? (
          <ReplyActionsScope canSend={scope.canSend ?? true} latest={scope.latest ?? true} sendText={(t) => (sent.push(t), 'Sent')}>
            {body}
          </ReplyActionsScope>
        ) : (
          body
        )}
      </Tooltip.Provider>,
    ),
  )
  return sent
}
const runButtons = () => host.querySelectorAll('button[aria-label="Ask the agent to run this"]')
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)
const box = (task: string) => host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${task}"]`)!

describe('shellCommandOf', () => {
  it('takes shell fences whole, and only the prompted lines of a console transcript', () => {
    expect(shellCommandOf('bash', 'npm ci\nnpm test\n')).toBe('npm ci\nnpm test')
    expect(shellCommandOf('console', '$ git status\nOn branch main\n$ git push')).toBe('git status\ngit push')
    expect(shellCommandOf('python', 'print(1)')).toBeUndefined()
    expect(shellCommandOf(undefined, 'ls')).toBeUndefined()
    expect(shellCommandOf('sh', '  \n')).toBeUndefined()
  })
})

describe('Run on a reply’s shell blocks', () => {
  it('asks the agent to run the command in a message, and only for shell blocks', () => {
    const sent = render(reply, {})
    expect(runButtons()).toHaveLength(1)
    act(() => (runButtons()[0] as HTMLButtonElement).click())
    expect(sent).toEqual([runMessage('npm test -- --run')])
    expect(sent[0]).toBe('Run this command:\n\nnpm test -- --run')
  })

  it('sits before Copy code in Tab order, and is missing where the chat can’t be sent to or outside a reply', () => {
    render(reply, {})
    const block = host.querySelector('[data-runs]')!
    expect([...block.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Ask the agent to run this', 'Copy code'])
    render(reply, { canSend: false })
    expect(runButtons()).toHaveLength(0)
    render(reply)
    expect(runButtons()).toHaveLength(0)
  })
})

describe('ticking a reply’s open tasks', () => {
  it('lets the user tick open tasks in the latest reply and reply with them, in the order ticked', () => {
    const sent = render(menu, {})
    expect(button('Reply with 1 ticked')).toBeUndefined()
    act(() => box('Open a PR').click())
    act(() => box('Add a changelog entry').click())
    expect(box('Open a PR').getAttribute('aria-checked')).toBe('true')
    act(() => box('Tag the release').click())
    act(() => box('Tag the release').click())
    act(() => button('Reply with 2 ticked')!.click())
    expect(sent).toEqual([tickedMessage(['Open a PR', 'Add a changelog entry'])])
    expect(sent[0]).toBe('Go ahead with:\n\n- Open a PR\n- Add a changelog entry')
    expect(button('Reply with 2 ticked')).toBeUndefined()
    expect(box('Open a PR').getAttribute('aria-checked')).toBe('false')
  })

  it('keeps done tasks read-only, and Clear unticks', () => {
    render(menu, {})
    expect(box('Bump the version').tagName).toBe('SPAN')
    expect(box('Bump the version').getAttribute('aria-readonly')).toBe('true')
    act(() => box('Open a PR').click())
    act(() => button('Clear')!.click())
    expect(box('Open a PR').getAttribute('aria-checked')).toBe('false')
  })

  it('stays read-only in an older reply, or where the chat can’t be sent to', () => {
    render(menu, { latest: false })
    expect(box('Open a PR').tagName).toBe('SPAN')
    render(menu, { canSend: false })
    expect(box('Open a PR').tagName).toBe('SPAN')
  })
})
