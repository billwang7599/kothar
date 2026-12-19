// @vitest-environment jsdom
// A question and a permission card both wait on the user, so they're drawn alike: amber edge on the amber tint
// ("amber means needs you", DESIGN.md), with the same padding and gap on the spacing scale.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PermissionPrompt, Verdict } from './permission.tsx'
import { QuestionCard } from './question.tsx'
import type { ChatView, Item } from '../state.ts'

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

const chat: ChatView = {
  id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false,
  createdAt: '2026-01-01T00:00:00.000Z', status: 'waiting', items: [], draft: '', queue: [],
}
const question: Extract<Item, { kind: 'question' }> = {
  kind: 'question',
  requestId: 'q1',
  outcome: 'pending',
  questions: [{ header: 'Detail', question: 'How much detail?', options: [{ label: 'Brief', description: '' }], multiSelect: false }],
}

const classes = (el: Element) => new Set(el.className.split(/\s+/))

test('a question card wears the amber of a card that needs you, like a permission card, on the spacing scale', () => {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <QuestionCard item={question} chat={chat} connected send={() => {}} />
            <PermissionPrompt
              permission={{ requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }}
              chat={chat}
              connected
              send={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const asking = classes(host.querySelector('[data-question]')!)
  const permission = classes(host.querySelector('[data-request="r1"]')!)
  for (const name of ['border-l-amber', 'bg-permission-bg', 'border-permission-border', 'px-12', 'py-12', 'gap-8']) {
    expect(asking.has(name), name).toBe(true)
    expect(permission.has(name), name).toBe(true)
  }
  expect(asking.has('border-l-accent')).toBe(false)
  expect([...asking].some((name) => /^(px|gap)-(10|14)$/.test(name))).toBe(false)
})

test('a card another window answered first says so quietly beside the answer, with no id', () => {
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <Verdict permission={{ requestId: 'r-9f3a', name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'denied', elsewhere: true }} />
        <Verdict permission={{ requestId: 'r-2', name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'allowed' }} />
      </Tooltip.Provider>,
    ),
  )
  const notes = host.querySelectorAll('[data-answered-elsewhere]')
  expect(notes).toHaveLength(1)
  expect(notes[0]!.textContent).toBe('in another window')
  expect(notes[0]!.getAttribute('role')).toBe('status')
  // Eases in (styles.css answered-elsewhere), quiet type, never an error.
  expect(classes(notes[0]!).has('answered-elsewhere')).toBe(true)
  expect(classes(notes[0]!).has('text-red')).toBe(false)
  expect(host.textContent).not.toContain('r-9f3a')
  expect(host.textContent).toContain('Denied')
})
