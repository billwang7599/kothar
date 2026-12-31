// @vitest-environment jsdom
// Settings → Engines → Models: a list's rows, with the buttons that move a model or take it out only where they do something.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, EngineInfo, ModelRow } from '@kothar/core/shared'
import { ModelListsSection, otherModels } from './models.tsx'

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

const ENGINES: EngineInfo[] = [
  { id: 'cc', name: 'Claude Code', enabled: true, installed: true, signedIn: true, models: ['Opus', 'Haiku'].map((m) => ({ id: m, label: m })) },
]
const row = (model: string): ModelRow => ({ engine: 'cc', model })

function show(lists: { chat: ModelRow[]; workers: ModelRow[] }) {
  const sent: ClientMessage[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ModelListsSection engines={ENGINES} lists={lists} connected send={(m) => sent.push(m)} />
      </Tooltip.Provider>,
    ),
  )
  return sent
}
const buttonsIn = (list: string) => [...container.querySelectorAll<HTMLButtonElement>(`ol[aria-label="${list} models"] button`)]
const names = (list: string) => buttonsIn(list).map((b) => b.getAttribute('aria-label'))

test('one model has no arrows, and the Chat list’s only one no Remove', () => {
  show({ chat: [row('Opus')], workers: [row('Haiku')] })
  expect(names('Chat')).toEqual([])
  expect(names('Subagents')).toEqual(['Remove Haiku · Claude Code'])
})

test('two models move and come out by icon buttons with names, drawn from the icon set', () => {
  const sent = show({ chat: [row('Opus'), row('Haiku')], workers: [] })
  expect(names('Chat')).toEqual([
    'Move Opus · Claude Code up',
    'Move Opus · Claude Code down',
    'Remove Opus · Claude Code',
    'Move Haiku · Claude Code up',
    'Move Haiku · Claude Code down',
    'Remove Haiku · Claude Code',
  ])
  for (const button of buttonsIn('Chat')) {
    expect(button.textContent).toBe('')
    expect(button.querySelector('svg')).not.toBeNull()
  }
  act(() => buttonsIn('Chat')[1]!.click())
  expect(sent.at(-1)).toEqual({ type: 'models.setList', role: 'chat', models: [row('Haiku'), row('Opus')] })
  act(() => buttonsIn('Chat')[5]!.click())
  expect(sent.at(-1)).toEqual({ type: 'models.setList', role: 'chat', models: [row('Opus')] })
})

test('other work with models of its own is named by the first that can run; empty lists, which use Chat’s, are not', () => {
  const engines: EngineInfo[] = [{ ...ENGINES[0]!, completes: true }]
  const lists = { chat: [row('Opus')], workers: [row('Gone'), row('Haiku')] }
  expect(otherModels({ engines, lists: { chat: [row('Opus')], workers: [] } })).toEqual([])
  expect(otherModels({ engines, lists })).toEqual([{ name: 'Subagents', model: 'Haiku' }])
  expect(otherModels({ engines, lists: { ...lists, workers: [row('Gone')] } })).toEqual([{ name: 'Subagents', model: 'Gone (can’t run now)' }])
  expect(otherModels({ engines, lists, memory: { engine: 'cc', model: 'Opus' } }).at(-1)).toEqual({ name: 'Summaries', model: 'Opus' })
})
