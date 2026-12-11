// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { ClientMessage } from '@kothar/core/shared'
import { afterEach, expect, test } from 'vitest'
import { GIT_MODE_NOTICE, GitModeNotice, keptText } from './git-mode-notice.tsx'
import { ANCHORS } from './settings/search.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

function render(kept?: number) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const sent: ClientMessage[] = []
  const opened: [string, string | undefined][] = []
  act(() =>
    root.render(
      <GitModeNotice
        workFolder={kept === undefined ? {} : { gitModeNotice: { kept } }}
        send={(m) => sent.push(m)}
        openSettings={(page, anchor) => opened.push([page, anchor])}
      />,
    ),
  )
  cleanups.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)!
  return { host, sent, opened, button }
}

test('says once that agents edit git folders directly, with the spaces kept on their copy, until OK', () => {
  expect(render().host.textContent).toBe('')

  const { host, sent, opened, button } = render(2)
  expect(host.querySelector('[role="status"]')?.textContent).toContain(`${GIT_MODE_NOTICE} ${keptText(2)}`)
  expect(keptText(2)).toBe('2 spaces stay on their worktrees, since they hold work you haven’t merged.')
  act(() => button('Change…').click())
  expect(opened).toEqual([['general', ANCHORS.gitMode]])
  act(() => button('OK').click())
  expect(sent).toEqual([{ type: 'gitMode.dismissNotice' }])

  expect(render(0).host.textContent).not.toContain('stay')
  expect(keptText(1)).toBe('One space stays on its worktree, since it holds work you haven’t merged.')
})
