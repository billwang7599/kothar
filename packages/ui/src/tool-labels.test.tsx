// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ChatEntry } from '@kothar/core/shared'
import { ItemView } from './chat/transcript-items.tsx'
import { initialState, reduce, type ChatView, type Item } from './state.ts'
import { failureLine, kotharToolName, LABELED_TOOLS, PLAIN_VERBS, rawArguments, stepLabel, toolLabel } from './tool-labels.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('kotharToolName', () => {
  test.each([
    ['mcp__kothar__spawn_subagent', 'spawn_subagent'],
    ['mcp__kothar__spawn_worker', 'spawn_worker'],
    ['kothar_send_message', 'send_message'],
    ['kothar/search_notes', 'search_notes'],
    ['kothar.start_process', 'start_process'],
  ])('reads %s, as each engine names it', (name, bare) => {
    expect(kotharToolName(name)).toBe(bare)
  })

  test.each(['Bash', 'Read', 'mcp__github__create_issue', 'mcp__kotharx__spawn_worker', 'spawn_worker'])(
    'leaves %s alone',
    (name) => expect(kotharToolName(name)).toBeUndefined(),
  )
})

describe('toolLabel', () => {
  const names: Record<string, string> = { w1: 'Fix the login bug' }
  const chatName = (id: string) => names[id] ?? id

  test('a submitted plan’s row gives its step count, not the goal the plan card shows just under it', () => {
    const goal = 'Make the pricing page load in under one second'
    expect(toolLabel('mcp__kothar__submit_plan', { goal, steps: ['Measure', 'Lazy-load', 'Measure again'] })).toEqual({
      label: 'Submitted plan · 3 steps',
    })
    expect(toolLabel('mcp__kothar__submit_plan', { goal, steps: ['Measure'] })).toEqual({ label: 'Submitted plan · 1 step' })
    expect(toolLabel('mcp__kothar__submit_plan', { goal })).toEqual({ label: 'Submitted plan' })
  })

  test('fills labels in from the arguments', () => {
    expect(toolLabel('mcp__kothar__spawn_subagent', { task: 'Fix the\n  login bug' })).toEqual({
      label: 'Started subagent',
      detail: 'Fix the login bug',
    })
    // Its old name, in older chats' logs.
    expect(toolLabel('mcp__kothar__spawn_worker', { task: 'Fix the\n  login bug' })).toEqual({
      label: 'Started subagent',
      detail: 'Fix the login bug',
    })
    expect(toolLabel('mcp__kothar__send_message', { chatId: 'w1', text: 'Rebase onto #470' }, chatName)).toEqual({
      label: 'Sent message to Fix the login bug',
      detail: 'Rebase onto #470',
    })
    expect(toolLabel('mcp__kothar__send_message', { chatId: 'gone', text: 'hi' }, chatName)?.label).toBe('Sent message to gone')
    expect(toolLabel('mcp__kothar__search_notes', { query: 'market' })).toEqual({ label: 'Searched notes', detail: '"market"' })
    expect(toolLabel('mcp__kothar__browser_open', { url: 'https://kothar.sh' })).toEqual({ label: 'Opened', detail: 'https://kothar.sh' })
    expect(toolLabel('mcp__kothar__browser_act', { steps: [{}, {}] })).toEqual({ label: 'Did 2 steps on the page' })
    expect(toolLabel('mcp__kothar__browser_act', { action: 'wait', text: 'Saved' })).toEqual({ label: 'Waited on the page', detail: '"Saved"' })
    expect(toolLabel('mcp__kothar__browser_act', { action: 'scroll' })).toEqual({ label: 'Scrolled the page' })
    expect(toolLabel('mcp__kothar__browser_act', { action: 'click', ref: 'e1' })).toEqual({ label: 'Clicked on the page' })
    expect(toolLabel('mcp__kothar__browser_eval', { script: '1' })).toEqual({ label: 'Ran a script on the page' })
    expect(toolLabel('mcp__kothar__start_process', { command: 'npm run dev', name: 'web' })).toEqual({
      label: 'Started process web',
      detail: 'npm run dev',
    })
    expect(toolLabel('mcp__kothar__start_process', { command: 'npm run dev' })?.label).toBe('Started process')
    expect(toolLabel('mcp__kothar__review_subagent', { workerId: 'w1', action: 'squash' }, chatName)?.label).toBe(
      'Squashed subagent Fix the login bug',
    )
    // The call ends well when the user says no too, so it never says the space was made.
    expect(toolLabel('mcp__kothar__create_chat', { name: 'App' })).toEqual({ label: 'Asked to make a space', detail: 'App' })
    expect(toolLabel('mcp__kothar__create_skill', { name: 'tidy' })).toEqual({ label: 'Asked to save a skill', detail: 'tidy' })
    // review_worker: its old name, in older chats' logs.
    expect(toolLabel('mcp__kothar__review_worker', { workerId: 'w1', action: 'merge' }, chatName)?.label).toBe(
      'Merged subagent Fix the login bug',
    )
  })

  test('a call that hasn’t done it yet, or never did, leads with the plain verb', () => {
    const start = { command: 'sleep 900', name: 'web' }
    expect(toolLabel('mcp__kothar__start_process', start, undefined, false)).toEqual({ label: 'Start process web', detail: 'sleep 900' })
    expect(toolLabel('mcp__kothar__submit_plan', { steps: ['a', 'b'] }, undefined, false)?.label).toBe('Submit plan · 2 steps')
    expect(toolLabel('mcp__kothar__read_note', { name: 'x' }, undefined, false)?.label).toBe('Read note')
    expect(toolLabel('mcp__kothar__date', {}, undefined, false)?.label).toBe('Look up date')
    expect(toolLabel('mcp__kothar__browser_act', { steps: [{}] }, undefined, false)?.label).toBe('Do 1 step on the page')
    // A word that only starts like a past verb is left alone.
    expect(toolLabel('mcp__kothar__review_subagent', { workerId: 'w1', action: 'keep' }, chatName, false)?.label).toBe(
      'Keep subagent Fix the login bug',
    )
  })

  test('every label leads with a verb that has a plain form', () => {
    const odd = { steps: [{}], action: 'set', questions: [{ question: 'q' }] }
    for (const tool of LABELED_TOOLS) {
      for (const input of [{}, odd]) {
        const { label } = toolLabel(`mcp__kothar__${tool}`, input)!
        const verb = Object.keys(PLAIN_VERBS).find((past) => label === past || label.startsWith(`${past} `))
        expect(verb, `${tool}: ${label}`).toBeDefined()
        expect(toolLabel(`mcp__kothar__${tool}`, input, undefined, false)!.label).toBe(`${PLAIN_VERBS[verb!]}${label.slice(verb!.length)}`)
      }
    }
  })

  test('Learned and MCP server tools have their own labels', () => {
    expect(toolLabel('mcp__kothar__learn', { text: 'Bill prefers\n short replies' })).toEqual({ label: 'Learned', detail: 'Bill prefers short replies' })
    expect(toolLabel('mcp__kothar__learn', { text: 'x' }, undefined, false)?.label).toBe('Learn')
    expect(toolLabel('mcp__kothar__forget_learned', { line: '12' })).toEqual({ label: 'Forgot learned line', detail: '12' })
    expect(toolLabel('mcp__kothar__mcp_servers', { action: 'list' })).toEqual({ label: 'Checked MCP servers' })
    expect(toolLabel('mcp__kothar__mcp_servers', { action: 'set', server: 'github', on: true })).toEqual({ label: 'Turned on MCP server', detail: 'github' })
    expect(toolLabel('mcp__kothar__mcp_servers', { action: 'set', server: 'github', on: false }, undefined, false)?.label).toBe('Turn off MCP server')
  })

  test('failureLine gives an error’s first line, without what engines wrap it in', () => {
    expect(failureLine('Home has no work folder, so processes can’t run here.\nmore')).toBe('Home has no work folder, so processes can’t run here.')
    expect(failureLine('<tool_use_error>Error: No process "p9"</tool_use_error>')).toBe('No process "p9"')
    expect(failureLine('MCP error -32603: cwd must be inside the space')).toBe('cwd must be inside the space')
    expect(failureLine('\n  \n')).toBeUndefined()
    expect(failureLine('')).toBeUndefined()
  })

  test('survives missing or odd arguments', () => {
    expect(toolLabel('mcp__kothar__spawn_worker', undefined)).toEqual({ label: 'Started subagent' })
    expect(toolLabel('mcp__kothar__spawn_worker', ['x'])).toEqual({ label: 'Started subagent' })
    expect(toolLabel('mcp__kothar__list_chats', {})).toEqual({ label: 'Listed chats' })
  })

  test('stepLabel says what an engine’s own tool did, in its row’s tense, whatever the engine calls it', () => {
    expect(stepLabel('Bash', 'shell', 'npm test', true)).toBe('Ran')
    expect(stepLabel('exec_command', 'shell', 'npm test', false)).toBe('Run')
    expect(stepLabel('Grep', 'search', 'roundCents', true)).toBe('Searched for')
    expect(stepLabel('grep_search', 'search', 'roundCents', false)).toBe('Search for')
    expect(stepLabel('Read', 'read', 'a.ts', false)).toBe('Read')
    expect(stepLabel('Write', 'edit', 'a.ts', true)).toBe('Edited')
    expect(stepLabel('apply_patch', undefined, 'a.ts', false)).toBe('Edit')
    expect(stepLabel('WebFetch', 'fetch', 'https://kothar.sh', true)).toBe('Opened page')
    // Engines count a web search as a fetch, and a query isn't a page.
    expect(stepLabel('WebSearch', 'fetch', 'react 20 release', false)).toBe('Search the web for')
    for (const name of ['TodoWrite', 'mcp__github__create_issue', 'mcp__kothar__some_new_tool']) expect(stepLabel(name, 'other', '', true)).toBeUndefined()
  })

  test('leaves engine tools, other servers and unlabelled Kothar tools to the plain row', () => {
    expect(toolLabel('Bash', { command: 'ls' })).toBeUndefined()
    expect(toolLabel('mcp__github__create_issue', { title: 'x' })).toBeUndefined()
    expect(toolLabel('mcp__kothar__some_new_tool', {})).toBeUndefined()
  })

  test('rawArguments keeps every argument, falling back to the summary', () => {
    expect(rawArguments({ task: 'a', checkout: 'own' }, 'ignored')).toBe('{\n  "task": "a",\n  "checkout": "own"\n}')
    expect(rawArguments(undefined, 'ls -la')).toBe('ls -la')
  })
})

test("a tool row keeps the call's arguments from the log", () => {
  const at = '2026-01-01T00:00:00.000Z'
  const entries: ChatEntry[] = [
    { at, type: 'tool.started', toolId: 't1', name: 'mcp__kothar__spawn_worker', kind: 'mcp', summary: '{"task":"x"}', input: { task: 'x' } },
    { at, type: 'tool.completed', toolId: 't1', output: '{"chatId":"w1"}', isError: false },
  ]
  const state = reduce(initialState, {
    type: 'snapshot',
    chats: [
      { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: at, status: 'idle', entries, draft: '', queue: [] },
    ],
  } as never)
  const item = state.chats.find((c) => c.id === 'c1')?.items.find((i) => i.kind === 'tool')
  expect(item).toMatchObject({ name: 'mcp__kothar__spawn_worker', input: { task: 'x' }, output: '{"chatId":"w1"}' })
})

describe('the tool row', () => {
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

  const chat = { id: 'c1', name: 'demo', items: [] } as unknown as ChatView
  const render = (item: Item) =>
    act(() =>
      root.render(
        <LazyMotion features={domAnimation}>
          <MotionConfig reducedMotion="always">
            <Tooltip.Provider>
              <ItemView item={item} chat={chat} connected send={() => {}} chatName={(id) => (id === 'w1' ? 'Fix login' : id)} />
            </Tooltip.Provider>
          </MotionConfig>
        </LazyMotion>,
      ),
    )
  const open = () => act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())

  test('a Kothar tool shows its label, and when open its real name, full arguments and output', () => {
    render({
      kind: 'tool',
      toolId: 't1',
      name: 'mcp__kothar__send_message',
      summary: '{"chatId":"w1","text":"Rebase please"}',
      input: { chatId: 'w1', text: 'Rebase please' },
      state: 'done',
      output: '{"delivered":"steered"}',
    })
    const row = container.querySelector('button[aria-expanded]')!
    expect(row.textContent).toContain('Sent message to Fix login')
    expect(row.textContent).toContain('Rebase please')
    expect(row.textContent).not.toContain('mcp__kothar__send_message')
    if (row.getAttribute('aria-expanded') !== 'true') open()
    expect(container.querySelector('[data-testid="tool-real-name"]')?.textContent).toBe('mcp__kothar__send_message')
    expect(container.querySelector('[data-testid="tool-arguments"]')?.textContent).toBe(
      '{\n  "chatId": "w1",\n  "text": "Rebase please"\n}',
    )
    expect(container.textContent).toContain('{"delivered":"steered"}')
  })

  const startProcess = (state: Extract<Item, { kind: 'tool' }>['state'], output = '', permission?: Extract<Item, { kind: 'tool' }>['permission']): Item => ({
    kind: 'tool',
    toolId: 't1',
    name: 'mcp__kothar__start_process',
    summary: '{"command":"sleep 900","name":"web"}',
    input: { command: 'sleep 900', name: 'web' },
    state,
    output,
    ...(permission && { permission }),
  })
  const label = () => container.querySelector('button[aria-expanded] > span:nth-of-type(2)')!
  const detail = () => container.querySelector('button[aria-expanded] > span:nth-of-type(3)')!

  test('a failed call says what it was asked to do, and why it failed, not that it did it', () => {
    render(startProcess('error', 'Home has no work folder, so processes can’t run here. Open a space with a folder, or make one, and start it there.\nmore'))
    expect(label().textContent).toBe('Start process web')
    expect(detail().textContent).toBe('Home has no work folder, so processes can’t run here. Open a space with a folder, or make one, and start it there.')
    expect(container.querySelector('button[aria-expanded]')!.textContent).toContain('Failed')
    // Open, it still shows the arguments whole.
    open()
    expect(container.querySelector('[data-testid="tool-arguments"]')?.textContent).toContain('sleep 900')
  })

  test('a call running, waiting, stopped or denied leads with the plain verb; a done one says what it did', () => {
    for (const state of ['running', 'waiting', 'stopped'] as const) {
      render(startProcess(state))
      expect(label().textContent, state).toBe('Start process web')
      expect(detail().textContent, state).toBe('sleep 900')
    }
    // Denied: its pill says why, and the row keeps the arguments.
    render(startProcess('error', 'The user said no', { outcome: 'denied', name: 'start_process', summary: '', input: {} } as never))
    expect(label().textContent).toBe('Start process web')
    expect(detail().textContent).toBe('sleep 900')
    render(startProcess('done', '{"id":"p1"}'))
    expect(label().textContent).toBe('Started process web')
  })

  test('a long label ends in an ellipsis once its detail has given way, and a short one is never cut', () => {
    render({ ...startProcess('done'), input: { command: 'sleep 900', name: 'web-dev-server-for-the-very-long-named-monorepo-package-frontend' } } as Item)
    // jsdom lays nothing out: the classes are what the browser cuts by.
    expect(label().className).toMatch(/\btruncate\b/)
    expect(label().className).toMatch(/\bmin-w-0\b/)
    expect(label().className).toMatch(/max-w-\[70%\]/)
    expect(label().className).not.toMatch(/\bshrink-0\b/)
    expect(detail().className).toMatch(/\bflex-1\b/)
    // With no detail beside it, a label takes the whole row.
    render({ kind: 'tool', toolId: 't2', name: 'mcp__kothar__list_chats', summary: '{}', input: {}, state: 'done', output: '' })
    expect(label().className).not.toMatch(/max-w/)
  })

  test('a failed call’s label gives way sooner, so the reason beside Failed has most of the row', () => {
    const long = 'web-dev-server-for-the-very-long-named-monorepo-package-frontend'
    render({ ...startProcess('error', 'Home has no work folder, so processes can’t run here.'), input: { command: 'sleep 900', name: long } } as Item)
    expect(label().className).toMatch(/max-w-\[45%\]/)
    expect(label().className).not.toMatch(/max-w-\[70%\]/)
    expect(label().className).toMatch(/\btruncate\b/)
    // A failed call with nothing to say, and one that didn't fail, keep the 70% cap beside their arguments.
    render({ ...startProcess('error', ''), input: { command: 'sleep 900', name: long } } as Item)
    expect(label().className).toMatch(/max-w-\[70%\]/)
    render({ ...startProcess('done', '{"id":"p1"}'), input: { command: 'sleep 900', name: long } } as Item)
    expect(label().className).toMatch(/max-w-\[70%\]/)
  })

  test('an engine’s own tool reads in plain words beside its command, and names itself opened', () => {
    render({ kind: 'tool', toolId: 't1', name: 'Bash', toolKind: 'shell', summary: 'ls -la', input: { command: 'ls -la' }, state: 'done', output: 'a' })
    const row = container.querySelector<HTMLElement>('button[aria-expanded]')!
    expect([...row.querySelectorAll(':scope > span:not([aria-hidden])')].map((s) => s.textContent)).toEqual(['Ran', 'ls -la'])
    expect(row.textContent).not.toContain('Bash')
    act(() => row.click())
    expect(container.querySelector('[data-testid="tool-real-name"]')!.textContent).toBe('Bash')
    // The command is already in the row, so its arguments aren't listed again.
    expect(container.querySelector('[data-testid="tool-arguments"]')).toBeNull()
  })

  test('any other tool keeps the plain row', () => {
    render({ kind: 'tool', toolId: 't1', name: 'TodoWrite', summary: 'ls -la', input: { command: 'ls -la' }, state: 'done', output: 'a' })
    const row = container.querySelector('button[aria-expanded]')!
    expect(row.textContent).toContain('TodoWrite')
    expect(row.textContent).toContain('ls -la')
    expect(container.querySelector('[data-testid="tool-real-name"]')).toBeNull()
    expect(container.querySelector('[data-testid="tool-arguments"]')).toBeNull()
  })
})
