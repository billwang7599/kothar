// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Tooltip } from 'radix-ui'
import { setLinked } from './connection.ts'
import { ExtensionViewer, LOADING_DELAY_MS, NO_ANSWER_MS } from './extension-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
const sent: ExtensionAction[] = []
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  sent.length = 0
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLinked(false)
  vi.useRealTimers()
})

const show = (props: { view?: ExtensionView; error?: string; name?: string; retry?: () => void; chatCard?: boolean }) =>
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ExtensionViewer {...props} act={(action) => sent.push(action)} />
      </Tooltip.Provider>,
    ),
  )
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!
const type = (input: HTMLInputElement | HTMLTextAreaElement, text: string) => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

test('a segmented control presses the chosen option and sends the others when picked', () => {
  show({
    view: {
      type: 'segmented',
      label: 'Show',
      value: 'preview',
      action: 'tab',
      options: [
        { value: 'preview', label: 'Preview' },
        { value: 'code', label: 'Code' },
      ],
    },
  })
  const group = host.querySelector('[role="group"]')!
  expect(group.getAttribute('aria-label')).toBe('Show')
  expect([...group.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
  act(() => button('Preview').click())
  expect(sent).toEqual([])
  act(() => button('Code').click())
  expect(sent).toEqual([{ name: 'tab', value: 'code' }])
})

test('a row’s label is never cut, its detail takes at most 30% and has a copy for narrow rows', () => {
  show({
    view: {
      type: 'list',
      items: [
        { key: 'a', label: 'Add the refunds endpoint', detail: 'Endpoint in src/refunds.ts' },
        { key: 'b', label: 'Write tests for the endpoint and the button', wrap: true },
      ],
    },
  })
  const labels = host.querySelectorAll('[data-row-label]')
  expect(labels[0]!.hasAttribute('title')).toBe(false)
  expect(labels[1]!.hasAttribute('title')).toBe(false)
  // Both labels wrap between words, never cut; the detail is what gives way.
  for (const label of labels) {
    expect(label.className).not.toContain('truncate')
    expect(label.className).toContain('wrap-break-word')
  }
  expect(host.querySelector('[data-detail]')!.className).toContain('max-w-[30%]')
  expect(host.querySelector('[data-detail]')!.className).toContain('truncate')
  expect(host.querySelector('[data-detail-under]')!.textContent).toBe('Endpoint in src/refunds.ts')
  expect(host.querySelector('ul')!.className).toContain('@container')
})

test('names wrap only between words; only mono text (paths, code) may break inside a word', () => {
  show({
    view: {
      type: 'stack',
      children: [
        { type: 'section', title: 'A long section title that has to wrap', children: [] },
        {
          type: 'list',
          items: [
            { key: 'r', label: 'Design philosophy research for Kothar', detail: 'Done · 2:06 PM', excerpt: { text: 'A long excerpt' } },
            { key: 'p', label: 'packages/ui/src/a-very-long-file-name.tsx', mono: true },
          ],
        },
        { type: 'text', text: 'Plain words wrap between words' },
        { type: 'text', text: 'a/very/long/path', mono: true },
      ],
    },
  })
  const html = host.innerHTML
  // No prose here may break mid-word: the only anywhere-breaks are on mono text.
  for (const el of host.querySelectorAll('[class*="anywhere"]')) expect(el.className).toContain('font-mono')
  expect(html).not.toContain('[overflow-wrap:anywhere]')
  const [name, path] = [...host.querySelectorAll('[data-row-label]')]
  expect(name!.className).toContain('wrap-break-word')
  expect(name!.className).not.toContain('truncate')
  expect(path!.className).toContain('wrap-anywhere')
  // The secondary text is what gets cut.
  expect(host.querySelector('[data-excerpt]')!.className).toContain('truncate')
  expect(host.querySelector('[data-detail]')!.className).toContain('truncate')
})

const form: ExtensionView = {
  type: 'form',
  key: 'plan',
  fields: [
    { name: 'goal', label: 'Goal', error: 'A plan needs a goal.' },
    { name: 'tests', label: 'Tests' },
  ],
  submit: { label: 'Save', action: 'save' },
  error: 'Couldn’t save.',
}

test('a form shows its own error and a field’s under that field, which hides once typed in', () => {
  show({ view: form })
  const goal = host.querySelector<HTMLInputElement>('input[aria-label="Goal"]')!
  expect(goal.getAttribute('aria-invalid')).toBe('true')
  const fieldError = host.querySelector('[data-field-error]')!
  expect(fieldError.textContent).toBe('A plan needs a goal.')
  expect(goal.getAttribute('aria-describedby')).toBe(fieldError.id)
  expect(host.querySelector('[data-form-error]')!.textContent).toBe('Couldn’t save.')
  type(goal, 'Refunds')
  expect(host.querySelector('[data-field-error]')).toBeNull()
  expect(goal.value).toBe('Refunds')
  // A new set of errors shows again, and what's typed stays.
  show({ view: { ...form, fields: [{ name: 'goal', label: 'Goal', error: 'Too long.' }, form.fields[1]!] } })
  expect(host.querySelector('[data-field-error]')!.textContent).toBe('Too long.')
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Goal"]')!.value).toBe('Refunds')
})

test('an empty state can carry a title and one quiet button', () => {
  show({ view: { type: 'empty', text: 'No processes' } })
  expect(host.innerHTML).toBe('<p class="text-sm text-faint">No processes</p>')
  show({
    view: {
      type: 'empty',
      title: 'No plan yet',
      text: 'Ask for a change with Plan first on.',
      action: { type: 'button', label: 'Use Plan first', variant: 'primary', action: { name: 'planFirst' } },
    },
  })
  expect(host.querySelector('[data-empty]')!.textContent).toContain('No plan yet')
  const use = button('Use Plan first')
  expect(use.className).not.toContain('bg-accent')
  act(() => use.click())
  expect(sent).toEqual([{ name: 'planFirst' }])
})

test('a panel that fails to draw names itself, folds the error under Details, and retries', () => {
  const retry = vi.fn()
  show({ error: 'TypeError: x is undefined', name: 'Plan', retry })
  expect(host.querySelector('[role="alert"] p')!.textContent).toBe('Couldn’t show Plan.')
  expect(host.querySelector('details summary')!.textContent).toBe('Details')
  expect(host.querySelector('details pre')!.textContent).toBe('TypeError: x is undefined')
  act(() => button('Retry').click())
  expect(retry).toHaveBeenCalledOnce()
  show({ error: 'boom' })
  expect(host.textContent).toContain('Couldn’t show this panel.')
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Retry')).toBe(false)
})

test('loading shows nothing for a moment, then quiet dots', () => {
  vi.useFakeTimers()
  show({})
  expect(host.querySelector('[data-loading]')!.textContent).toBe('Loading…')
  expect(host.querySelector('[data-loading-dots]')).toBeNull()
  act(() => vi.advanceTimersByTime(LOADING_DELAY_MS))
  expect(host.querySelector('[data-loading-dots]')).not.toBeNull()
})

const waiting = () => host.querySelector('[data-loading]') !== null
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))

test('a panel that never answers says so after a while, with Retry, and draws the moment its view comes', () => {
  vi.useFakeTimers()
  setLinked(true)
  const retry = vi.fn()
  show({ name: 'Files', retry })
  pass(NO_ANSWER_MS - 1)
  expect(waiting()).toBe(true)
  pass(1)
  expect(host.textContent).toBe('Files hasn’t answered yet.Retry')
  // Not an alarm: it hasn't failed.
  expect(host.querySelector('[role="status"]')).not.toBeNull()
  expect(host.querySelector('[role="alert"]')).toBeNull()
  // Retry asks once and goes back to the dots, then says it again after as long.
  act(() => button('Retry').click())
  expect(retry).toHaveBeenCalledOnce()
  expect(waiting()).toBe(true)
  pass(LOADING_DELAY_MS)
  expect(host.querySelector('[data-loading-dots]')).not.toBeNull()
  pass(NO_ANSWER_MS)
  expect(host.textContent).toContain('hasn’t answered yet')
  show({ name: 'Files', retry, view: { type: 'text', text: 'Here at last' } })
  expect(host.textContent).toBe('Here at last')
})

// A frame later, focus is handed on (handFocusOnIfGone); jsdom's frames are real, and so is the observer that asks for one.
const inPanel = async (props: Parameters<typeof show>[0], press: MouseEventInit) => {
  const panel = document.createElement('div')
  panel.setAttribute('role', 'tabpanel')
  document.body.append(panel)
  panel.append(host)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  setLinked(true)
  show(props)
  pass(NO_ANSWER_MS)
  button('Retry').focus()
  act(() => void button('Retry').dispatchEvent(new MouseEvent('click', { bubbles: true, ...press })))
  return panel
}
const twoFrames = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

test('Retry pressed by keyboard keeps focus in the panel, before and after its view comes, and says it’s trying again', async () => {
  const panel = await inPanel({ name: 'Files', retry: () => {} }, { detail: 0 })
  try {
    await twoFrames()
    expect(document.activeElement).toBe(panel)
    // Said by a line that was there before its words, which is what makes a screen reader say them.
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Trying again…')
    show({ name: 'Files', view: { type: 'text', text: 'Here at last' } })
    await twoFrames()
    expect(document.activeElement).toBe(panel)
  } finally {
    document.body.append(host)
    panel.remove()
  }
})

test('Retry pressed with the mouse moves focus nowhere', async () => {
  const panel = await inPanel({ name: 'Files', retry: () => {} }, { detail: 1 })
  try {
    await twoFrames()
    expect(document.activeElement).toBe(document.body)
  } finally {
    document.body.append(host)
    panel.remove()
  }
})

test('the line that says a panel is trying again is there, empty, while it first waits', () => {
  vi.useFakeTimers()
  setLinked(true)
  show({ name: 'Files', retry: () => {} })
  const line = host.querySelector('[role="status"]')!
  expect(line.textContent).toBe('')
  pass(NO_ANSWER_MS)
  act(() => button('Retry').click())
  expect(line.isConnected).toBe(true)
  expect(line.textContent).toBe('Trying again…')
})

test('a panel isn’t blamed for a lost connection: the wait counts only while connected, and starts again after', () => {
  vi.useFakeTimers()
  show({ name: 'Files' })
  pass(NO_ANSWER_MS * 3)
  expect(waiting()).toBe(true)
  act(() => setLinked(true))
  pass(NO_ANSWER_MS)
  expect(host.textContent).toBe('Files hasn’t answered yet.')
  act(() => setLinked(false))
  expect(waiting()).toBe(true)
  act(() => setLinked(true))
  pass(NO_ANSWER_MS - 1)
  expect(waiting()).toBe(true)
})

test('another panel in the same place gets its own wait', () => {
  vi.useFakeTimers()
  setLinked(true)
  show({ name: 'Files' })
  pass(NO_ANSWER_MS)
  show({ name: 'Tasks' })
  expect(waiting()).toBe(true)
})

const split = (open: boolean | undefined): ExtensionView => ({
  type: 'split',
  open,
  back: { name: 'close' },
  side: { type: 'list', items: [{ key: 'a', label: 'A note', action: { name: 'open', value: 'a' } }] },
  main: { type: 'text', text: 'The note' },
})

test('a split marks which pane a narrow window shows, and Back returns to the list', () => {
  show({ view: split(undefined) })
  expect(host.querySelector('[data-split]')!.hasAttribute('data-pane')).toBe(false)
  show({ view: split(false) })
  expect(host.querySelector('[data-split]')!.getAttribute('data-pane')).toBe('side')
  expect(host.querySelector('[data-split-main]')!.className).toContain('@max-[559px]:hidden')
  show({ view: split(true) })
  expect(host.querySelector('[data-split]')!.getAttribute('data-pane')).toBe('main')
  expect(host.querySelector('[data-split-side]')!.className).toContain('@max-[559px]:hidden')
  act(() => host.querySelector<HTMLButtonElement>('[data-split-back]')!.click())
  expect(sent).toEqual([{ name: 'close' }])
  expect(host.querySelector('[data-split]')!.getAttribute('data-pane')).toBe('side')
  act(() => button('A note').click())
  expect(host.querySelector('[data-split]')!.getAttribute('data-pane')).toBe('main')
})

test("a stack's gap is 4, 8, 12 or 20 px, normal when unset or unknown", () => {
  const gaps = ['tight', 'normal', 'relaxed', 'loose', undefined, 'roomy'] as const
  show({
    view: {
      type: 'stack',
      children: gaps.map((gap) => ({ type: 'stack', gap: gap as 'tight', children: [{ type: 'text', text: String(gap) }] })),
    },
  })
  const classOf = (text: string) => [...host.querySelectorAll('div')].find((d) => d.textContent === text && d.className.includes('flex-col'))!.className
  expect(classOf('tight')).toContain('gap-4')
  expect(classOf('normal')).toContain('gap-8')
  expect(classOf('relaxed')).toContain('gap-12')
  expect(classOf('loose')).toContain('gap-20')
  expect(classOf('loose')).not.toContain('gap-18')
  expect(classOf('undefined')).toContain('gap-8')
  expect(classOf('roomy')).toContain('gap-8')
})

test('prose with a status at the row’s end keeps it beside the first line, however long the prose', () => {
  show({ view: { type: 'row', justify: 'between', children: [{ type: 'markdown', text: '3. Draw `Switch` in Settings' }, { type: 'badge', text: 'Next' }] } })
  const row = host.querySelector('[data-prose-row]')!
  expect(row.className).not.toContain('flex-wrap')
  expect(row.querySelector('ol')!.getAttribute('start')).toBe('3')
  expect(row.querySelector('code')!.textContent).toBe('Switch')
  expect(row.lastElementChild!.textContent).toBe('Next')
})

test('the buttons that answer a card in the chat are an approval card’s size; every other one stays small', () => {
  const answers: ExtensionView = {
    type: 'row',
    children: [
      { type: 'button', label: 'Approve', variant: 'primary', action: { name: 'approve' } },
      { type: 'button', label: 'Edit', action: { name: 'edit' } },
    ],
  }
  const open: ExtensionView = { type: 'row', children: [{ type: 'button', label: 'Open plan', variant: 'ghost', action: { name: 'open' } }] }
  const form: ExtensionView = { type: 'form', key: 'f', fields: [], submit: { label: 'Save', action: 'save' } }
  const view: ExtensionView = { type: 'stack', children: [answers, open, form] }
  const big = () => ['Approve', 'Edit', 'Open plan', 'Save'].filter((label) => button(label).className.includes('h-control'))
  show({ view, chatCard: true })
  expect(big()).toEqual(['Approve', 'Edit', 'Save'])
  show({ view })
  expect(big()).toEqual([])
})
