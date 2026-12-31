// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest'
import { ExtensionViewer as LateExtensionViewer } from './extension-viewer.tsx'
import type { ClientMessage, NoteViewInfo } from '@kothar/core/shared'
import type { ExtensionView } from '@kothar/extension-api'
import { NoteView } from './chat/note-view.tsx'
import { forgetExtensionIcons, rememberExtensionIcons } from './panel-icons.tsx'
import { WAITING_LOOK } from './shared-classes.ts'
import { foldSteps, noteViewKey, type Item, type PanelView } from './state.ts'

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const view = { id: 'run', key: 'r1' }

const show = (sent: ClientMessage[], offered?: NoteViewInfo[], views?: Record<string, PanelView>) =>
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <NoteView chatId="c" extension="deep-research" view={view} text="Deep research: Greek letters?" offered={offered} views={views} connected send={(m) => sent.push(m)} />
      </Tooltip.Provider>,
    ),
  )

test('a live card asks for its view, draws it, sends its buttons back, and asks again when the extensions draw', () => {
  const sent: ClientMessage[] = []
  const offered = [{ extension: 'deep-research', id: 'run' }]
  show(sent, offered)
  expect(sent).toEqual([{ type: 'extension.noteView.get', chatId: 'c', extension: 'deep-research', noteView: 'run', key: 'r1' }])
  expect(container.textContent).toContain('Loading')
  const views = {
    [noteViewKey('c', 'deep-research', 'run', 'r1')]: {
      view: { type: 'stack' as const, children: [{ type: 'badge' as const, text: 'Researching 1 of 2' }, { type: 'button' as const, label: 'Stop', action: { name: 'stop' } }] },
    },
  }
  show(sent, offered, views)
  expect(container.textContent).toContain('Researching 1 of 2')
  act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Stop')!.click())
  expect(sent.at(-1)).toEqual({ type: 'extension.noteView.action', chatId: 'c', extension: 'deep-research', noteView: 'run', key: 'r1', action: { name: 'stop' } })
  // The chat's extensions drew again (a new list): it asks again.
  const before = sent.length
  show(sent, [{ extension: 'deep-research', id: 'run' }], views)
  expect(sent.length).toBe(before + 1)
})

test('shows the note’s text while the extension can’t draw it', () => {
  const sent: ClientMessage[] = []
  show(sent, [])
  expect(sent).toEqual([])
  expect(container.textContent).toBe('Deep research: Greek letters?')
})

test('a live card stays in view when its turn’s steps fold', () => {
  const items: Item[] = [
    { kind: 'user', text: 'Research it' },
    { kind: 'tool', toolId: 't1', name: 'deep_research', summary: '', state: 'done', output: '' },
    { kind: 'note', text: 'Deep research', extension: 'deep-research', view },
    { kind: 'tool', toolId: 't2', name: 'read', summary: '', state: 'done', output: '' },
    { kind: 'text', text: 'Done' },
  ]
  const rows = foldSteps(items, false)
  expect(rows.some((r) => 'item' in r && r.item.kind === 'note')).toBe(true)
})

test('a card that waits for the user looks as an approval does, whichever extension draws it, and is plain once answered', () => {
  const offered = [{ extension: 'deep-research', id: 'run' }]
  const key = noteViewKey('c', 'deep-research', 'run', 'r1')
  const card = () => container.querySelector<HTMLElement>('[data-note-view]')!
  const drawn = { view: { type: 'text' as const, text: 'Start this?' } }
  show([], offered, { [key]: { ...drawn, waiting: true } })
  expect(card().className).toContain(WAITING_LOOK)
  show([], offered, { [key]: drawn })
  expect(card().className).not.toMatch(/amber|permission/)
  expect(card().className).toContain('bg-elevated')
  // A card whose extension can't draw it now asks nothing.
  show([], [], { [key]: { ...drawn, waiting: true } })
  expect(card().className).not.toMatch(/amber|permission/)
})

test('only a card’s first line keeps room for the corner icon; a view that starts with something else keeps it all the way down', () => {
  act(() => rememberExtensionIcons([{ extension: 'deep-research', icon: 'search' }]))
  const offered = [{ extension: 'deep-research', id: 'run' }]
  const body = (view: ExtensionView) => {
    show([], offered, { [noteViewKey('c', 'deep-research', 'run', 'r1')]: { view } })
    return container.querySelector('.note-view-body')!.className.split(' ').filter((c) => c.includes('pr-28'))
  }
  const text = { type: 'text' as const, text: 'Words' }
  expect(body({ type: 'stack', children: [{ type: 'row', children: [text] }, text] })).toEqual(['[&>*>:first-child]:pr-28'])
  expect(body({ type: 'stack', children: [{ type: 'card', title: 'Part', children: [text] }, text] })).toEqual(['pr-28'])
  expect(body(text)).toEqual(['pr-28'])
  act(() => forgetExtensionIcons())
})
