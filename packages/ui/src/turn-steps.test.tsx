// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ClientMessage } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { openFoldersPanel } from './chat/space-folders.tsx'
import { mcpToolTitle } from './chat/transcript-items.tsx'
import { reloadSteps, showStepsByDefault } from './steps.ts'
import type { ChatView, Item } from './state.ts'

vi.mock('./chat/space-folders.tsx', async (original) => ({ ...(await original<object>()), openFoldersPanel: vi.fn() }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  localStorage.clear()
  reloadSteps()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
  reloadSteps()
  vi.unstubAllGlobals()
})

type Tool = Extract<Item, { kind: 'tool' }>
const tool = (toolId: string, name: string, summary: string, state: Tool['state'] = 'done', more: Partial<Tool> = {}): Item => ({
  kind: 'tool',
  toolId,
  name,
  summary,
  state,
  output: state === 'error' ? 'failed' : 'ok',
  ...more,
})

const USER: Item = { kind: 'user', text: 'Why do the invoice tests fail on CI?' }
const STEPS: Item[] = [
  tool('t1', 'Read', 'src/invoices/totals.ts'),
  tool('t2', 'Bash', 'npm test -- invoices', 'error'),
  tool('t3', 'Grep', 'roundCents'),
  tool('t4', 'Edit', 'src/invoices/totals.ts'),
  tool('t5', 'mcp__github__get_pull_request', '{"number":412}', 'error'),
  tool('t6', 'mcp__kothar__spawn_subagent', '{"task":"Write tests for rounding"}', 'done', { input: { task: 'Write tests for rounding' } }),
  tool('t7', 'Bash', 'npm test', 'stopped'),
]
const REPLY: Item = { kind: 'text', text: 'Fixed the rounding in totals.ts.' }
const TURN: Item[] = [USER, ...STEPS, REPLY]

function render(items: Item[], status: ChatView['status'] = 'idle', more: Partial<ChatView> = {}, send: (command: ClientMessage) => void = () => {}) {
  const view: ChatView = {
    id: 'c1',
    name: 'billing-api',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status,
    items,
    draft: '',
    queue: [],
    ...more,
  }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Chat
              chat={view}
              chats={[view]}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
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
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const rows = () => [...container.querySelectorAll<HTMLButtonElement>('[data-item-kind] button[aria-expanded]')]
const fold = () => container.querySelector<HTMLButtonElement>('[data-item-kind="steps"] > div > button[aria-expanded]')
const failedShown = () => [...container.querySelectorAll('[data-failed-steps] button[aria-expanded]')].map((b) => b.textContent)
const visibleText = (el: Element) => {
  const copy = el.cloneNode(true) as Element
  copy.querySelectorAll('.sr-only').forEach((n) => n.remove())
  return copy.textContent
}

const ERROR: Item = { kind: 'error', text: 'Out of tokens' }

test('a failed step the agent got past is a quiet count, with nothing pinned under the fold', () => {
  render(TURN)
  expect(visibleText(fold()!)).toBe('Edited 1 file, ran 1 command·2 failed')
  expect(fold()!.textContent).toBe('Edited 1 file, ran 1 command·, 2 failed')
  // The chevron is hidden from screen readers too, so look for the dot among what's hidden.
  expect([...fold()!.querySelectorAll('[aria-hidden="true"]')].map((e) => e.textContent)).toContain('·')
  const count = fold()!.querySelector('[data-failed-count]')!
  expect(count.textContent).toBe('2 failed')
  expect(count.className).not.toContain('text-red')
  expect(container.querySelector('[data-failed-steps]')).toBeNull()
  // Opened, the list still marks which ones in red.
  act(() => fold()!.click())
  const failed = rows().find((r) => r.textContent!.includes('npm test -- invoices'))!
  expect(failed.querySelector('.text-red')!.textContent).toBe('Failed')
})

test('steps an error ended the turn on count their failures in red and keep them in view; the runs before stay quiet', () => {
  const early = [tool('a1', 'Bash', 'npm run lint', 'error'), tool('a2', 'Read', 'a.ts')]
  render([USER, ...early, { kind: 'text', text: 'Lint is off here. Testing instead.' }, ...STEPS, ERROR])
  const counts = [...container.querySelectorAll('[data-failed-count]')]
  expect(counts.map((c) => [c.textContent, c.className.includes('text-red')])).toEqual([['1 failed', false], ['2 failed', true]])
  expect(failedShown()).toEqual([expect.stringContaining('npm test -- invoices'), expect.stringContaining('Get pull request')])
})

test('while the turn runs a failed step is quiet from the start, so nothing goes from under the reader as it goes on', () => {
  const steps = [tool('t1', 'Read', 'a.ts'), tool('t2', 'Bash', 'npm test', 'error')]
  for (const more of [[], [tool('t3', 'Read', 'b.ts', 'running')], [REPLY]]) {
    render([USER, ...steps, ...more], 'running')
    expect(container.querySelector('[data-failed-steps]')).toBeNull()
    expect(fold()!.querySelector('[data-failed-count]')!.className).not.toContain('text-red')
  }
})

test('an error the turn went on from leaves its steps quiet', () => {
  render([USER, tool('t1', 'Read', 'a.ts'), tool('t2', 'Bash', 'npm test', 'error'), ERROR, tool('t3', 'Read', 'b.ts'), REPLY])
  expect(container.querySelector('[data-failed-steps]')).toBeNull()
})

test('a lone failed step the agent got past says Failed quietly, in red when the turn ended on it', () => {
  const failed = tool('t1', 'Bash', 'npm test', 'error')
  const mark = () => [...rows()[0]!.querySelectorAll('span')].find((s) => s.textContent === 'Failed')!.className
  render([USER, failed, REPLY])
  expect(mark()).not.toContain('text-red')
  render([USER, failed, ERROR])
  expect(mark()).toContain('text-red')
})

test('a clean turn says what it did, with no counts beside', () => {
  render([USER, tool('t1', 'Read', 'a.ts'), tool('t2', 'Edit', 'a.ts'), REPLY])
  expect(fold()!.textContent).toBe('Edited 1 file, read 1 file')
  expect(container.querySelector('[data-failed-steps]')).toBeNull()
})

test('the failed steps a turn ended on stay in view while it’s folded, and open their detail with one click', () => {
  render([USER, ...STEPS, ERROR])
  expect(fold()!.getAttribute('aria-expanded')).toBe('false')
  expect(failedShown()).toEqual([expect.stringContaining('npm test -- invoices'), expect.stringContaining('Get pull request')])
  expect(failedShown().every((t) => t!.includes('Failed'))).toBe(true)
  const [first] = [...container.querySelectorAll<HTMLButtonElement>('[data-failed-steps] button[aria-expanded]')]
  act(() => first!.click())
  expect(container.querySelector('[data-failed-steps]')!.textContent).toContain('failed')
  act(() => fold()!.click())
  expect(container.querySelector('[data-failed-steps]')).toBeNull()
})

test('unfolded steps are quiet one-line rows with human names, and no MCP id in a row', () => {
  render(TURN)
  act(() => fold()!.click())
  const steps = rows().filter((b) => b !== fold())
  expect(steps).toHaveLength(7)
  for (const row of steps) {
    expect(row.className).toContain('h-28')
    expect(row.closest('[data-quiet]')).not.toBeNull()
    expect(row.textContent).not.toMatch(/mcp__/)
  }
  expect(steps.map((r) => r.textContent)).toEqual(
    expect.arrayContaining([expect.stringContaining('Get pull request'), expect.stringContaining('Started subagent')]),
  )
  const worker = steps.find((r) => r.textContent!.includes('Started subagent'))!
  act(() => worker.click())
  expect(container.querySelector('[data-testid="tool-real-name"]')?.textContent).toBe('mcp__kothar__spawn_subagent')
})

test('a row marks only states that are not done', () => {
  render([USER, tool('a', 'Read', 'a.ts'), tool('b', 'Bash', 'npm test', 'error'), tool('c', 'Bash', 'npm run build', 'stopped'), tool('d', 'Bash', 'npm run dev', 'running')], 'running')
  const byName = (summary: string) => rows().find((r) => r.textContent!.includes(summary))!
  act(() => fold()?.click())
  expect(byName('a.ts').textContent).not.toMatch(/Done|Failed|Stopped/)
  expect(byName('npm test').textContent).toContain('Failed')
  expect(byName('npm run build').textContent).toContain('Stopped')
  expect(byName('npm run dev').querySelector('[data-running-time]')).not.toBeNull()
})

const denied = (toolId: string, path: string, auto = false): Item =>
  tool(toolId, 'Edit', path, 'error', {
    output: 'Denied',
    permission: { requestId: `r-${toolId}`, name: 'Edit', toolKind: 'edit', summary: path, input: {}, path, outcome: 'denied', ...(auto && { auto: true as const }) },
  })

test('a denied step reads as Denied, with no Failed beside it, and the fold counts it as denied', () => {
  render([USER, tool('t1', 'Edit', '4 files in src/'), denied('t2', '~/code/deploy/.env'), REPLY])
  expect(visibleText(fold()!)).toBe('Edited 1 file·1 denied')
  expect(fold()!.querySelector('[data-failed-count]')).toBeNull()
  const count = fold()!.querySelector('[data-denied-count]')!
  expect(count.textContent).toBe('1 denied')
  expect(count.className).toContain('text-red')
  expect(failedShown()).toEqual([expect.stringContaining('deploy/.env')])
  expect(failedShown()[0]).toContain('Denied')
  expect(failedShown()[0]).not.toContain('Failed')
})

test('an edit Kothar refused by itself reads as Blocked in grey, apart from the ones the user denied', () => {
  render([USER, denied('t1', '../secrets.env'), denied('t2', '~/code/deploy/a.ts', true), tool('t3', 'Read', 'a.ts'), REPLY])
  expect(visibleText(fold()!)).toBe('Read 1 file·1 denied·1 blocked')
  const pills = [...container.querySelectorAll('[data-failed-steps] [data-verdict]')]
  expect(pills.map((pill) => pill.textContent)).toEqual(['Denied', 'Blocked'])
  expect(pills[1]!.className).toContain('text-muted')
  // An older chat's log doesn't say why, so nothing is claimed about folders.
  expect(container.querySelector('[data-blocked-outside]')).toBeNull()
})

describe('an edit blocked for being outside the folders', () => {
  const ADVICE = 'Kothar lets this chat edit only inside /work. Work there, or ask the user to add the folder.'
  const entries = [{ at: '2026-01-01T00:00:00.000Z', type: 'permission.resolved' as const, requestId: 'r-t1', allow: false, auto: true as const, outside: true as const }]
  const blocked = { ...denied('t1', '~/code/deploy/a.ts', true), output: ADVICE } as Item
  const line = () => container.querySelector('[data-blocked-outside]')
  afterEach(() => vi.mocked(openFoldersPanel).mockClear())

  test('says so for the user, and Add folder… only opens the folders panel', () => {
    const send = vi.fn()
    render([USER, blocked, REPLY], 'idle', { entries }, send)
    expect(line()!.textContent).toBe("This file is outside the space's foldersAdd folder…")
    act(() => rows()[0]!.click())
    expect(container.textContent).not.toContain('ask the user')
    send.mockClear()
    act(() => line()!.querySelector('button')!.click())
    expect(openFoldersPanel).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  test('offers no button where a folder can’t be added', () => {
    for (const more of [{ worker: true as const }, { extension: 'home' }]) {
      render([USER, blocked, REPLY], 'idle', { entries, ...more } as Partial<ChatView>)
      expect(line()!.textContent, JSON.stringify(more)).toBe("This file is outside the space's folders")
    }
  })
})

test('a failed step still counts as failed, with no denied count', () => {
  render([USER, tool('t1', 'Read', 'a.ts'), tool('t2', 'Bash', 'npm test', 'error'), REPLY])
  expect(visibleText(fold()!)).toBe('Read 1 file·1 failed')
  expect(fold()!.querySelector('[data-denied-count]')).toBeNull()
})

test('a turn with both counts each, failed first, and keeps only the denied one in view while folded', () => {
  render([USER, tool('t1', 'Bash', 'npm test', 'error'), denied('t2', '../secrets.env'), tool('t3', 'Read', 'a.ts'), REPLY])
  expect(visibleText(fold()!)).toBe('Read 1 file·1 failed·1 denied')
  expect(fold()!.textContent).toBe('Read 1 file·, 1 failed·, 1 denied')
  expect(failedShown()).toEqual([expect.stringContaining('secrets.env')])
})

test('a step on its own is a quiet row, as in an opened list', () => {
  render([USER, tool('t1', 'Read', 'a.ts'), REPLY])
  expect(fold()).toBeNull()
  expect(rows()[0]!.closest('[data-quiet]')).not.toBeNull()
})

test('the Unfolded setting lists every turn open, its rows quiet', () => {
  act(() => showStepsByDefault(true))
  render([...TURN, { kind: 'user', text: 'And the PDF export?' }, ...STEPS, REPLY])
  expect(fold()!.getAttribute('aria-expanded')).toBe('true')
  const quiet = rows().filter((b) => b !== fold() && b.closest('[data-quiet]'))
  expect(quiet.length).toBeGreaterThanOrEqual(14)
  act(() => showStepsByDefault(false))
  expect(fold()!.getAttribute('aria-expanded')).toBe('false')
})

test('a live turn stays unfolded from its approval through the question to the answer, its rows never remounted', () => {
  const permission = { requestId: 'p1', name: 'Bash', toolKind: 'shell' as const, summary: 'ls -la', input: { command: 'ls -la' } }
  const before: Item[] = [USER, { kind: 'text', text: 'Looking first.' }, tool('t1', 'Read', 'README.md')]
  const asked = (outcome: 'pending' | 'allowed') =>
    tool('t2', 'Bash', 'ls -la', outcome === 'pending' ? 'waiting' : 'done', { permission: { ...permission, outcome } })
  const question = (outcome: 'pending' | 'answered'): Item => ({
    kind: 'question',
    requestId: 'q1',
    questions: [{ header: 'Detail', question: 'How much detail?', multiSelect: false, options: [{ label: 'Brief', description: 'One line' }, { label: 'Thorough', description: 'Every file' }] }],
    outcome,
    ...(outcome === 'answered' && { answers: { 'How much detail?': ['Brief'] } }),
  })

  render([...before, asked('pending')], 'waiting')
  const read = rows().find((r) => r.textContent!.includes('README.md'))!
  expect(fold()).toBeNull()

  render([...before, asked('allowed')], 'running')
  expect(fold()).toBeNull()
  render([...before, asked('allowed'), question('pending')], 'waiting')
  expect(fold()).toBeNull()
  expect(container.querySelector('[data-question]')).not.toBeNull()
  render([...before, asked('allowed'), question('answered'), { kind: 'text', text: 'Brief it is.' }], 'running')
  expect(fold()).toBeNull()
  expect(read.isConnected).toBe(true)

  render([...before, asked('allowed'), question('answered'), { kind: 'text', text: 'Brief it is.' }], 'idle')
  // "Looking first." is a reply, so only the read, the approved command and the answered question fold.
  expect(fold()!.textContent).toBe('Ran 1 command, read 1 file')
  expect(texts()[0]).toBe('Looking first.')
})

const texts = () => [...container.querySelectorAll('[data-item-kind="text"]')].map((t) => t.textContent!.trim())
const folds = () => [...container.querySelectorAll<HTMLButtonElement>('[data-item-kind="steps"] > div > button[aria-expanded]')]

test('text written before a tool call stays a reply, with each run of steps around it folded on its own', () => {
  const ask = 'Which export do you want?\n\n1. PDF\n2. CSV'
  const turn: Item[] = [
    USER,
    { kind: 'text', text: ask },
    tool('t1', 'Read', 'a.ts'),
    tool('t2', 'Bash', 'npm test', 'error'),
    { kind: 'text', text: 'Found it.' },
    tool('t3', 'Edit', 'a.ts'),
    REPLY,
  ]
  render(turn)
  expect(texts()).toEqual([expect.stringContaining('Which export do you want?'), 'Found it.', 'Fixed the rounding in totals.ts.'])
  expect(folds().map((f) => visibleText(f))).toEqual(['Read 1 file·1 failed'])
  // The lone edit between two replies is a row of its own instead of folding into "1 step".
  const edit = rows().find((r) => r.textContent!.includes('a.ts') && r.closest('[data-item-kind="tool"]'))!
  expect(edit.closest('[data-quiet]')).not.toBeNull()
  expect(container.querySelector('[data-item-kind="text"] [data-quiet]')).toBeNull()

  act(() => showStepsByDefault(true))
  expect(texts()).toHaveLength(3)
  for (const text of container.querySelectorAll('[data-item-kind="text"]')) expect(text.closest('[data-quiet]')).toBeNull()
  // Unfolded, every step of the turn is a quiet row, the lone edit too.
  const steps = rows().filter((b) => b.closest('[data-item-kind="tool"]'))
  expect(steps.length).toBeGreaterThanOrEqual(1)
  for (const row of steps) expect(row.closest('[data-quiet]')).not.toBeNull()
})

test('a live turn that never asked anything still folds as it goes', () => {
  render([USER, tool('t1', 'Read', 'a.ts'), tool('t2', 'Edit', 'a.ts', 'running')], 'running')
  expect(fold()!.textContent).toBe('Edited 1 file, read 1 file')
})

test('MCP tool names read as words', () => {
  expect(mcpToolTitle('mcp__github__get_pull_request')).toBe('Get pull request')
  expect(mcpToolTitle('mcp__linear-server__create-issue')).toBe('Create issue')
  expect(mcpToolTitle('Bash')).toBeUndefined()
})

test('a lone Started subagent is a plain step row, not a filled bar, even when the user approved it', () => {
  const spawn = tool('t1', 'mcp__kothar__spawn_subagent', '{"task":"Check the README"}', 'done', { input: { task: 'Check the README' } })
  render([USER, { kind: 'text', text: 'Starting a subagent for that.' }, spawn, { kind: 'text', text: 'It’s running.' }])
  const started = rows().find((r) => r.textContent!.includes('Started subagent'))!
  expect(started.parentElement!.hasAttribute('data-quiet')).toBe(true)
  expect(started.parentElement!.className).not.toContain('bg-panel')
  const approved = { requestId: 'r1', name: 'spawn_subagent', toolKind: 'mcp' as const, summary: '', input: {}, outcome: 'allowed' as const }
  render([USER, { kind: 'text', text: 'Starting a subagent for that.' }, { ...spawn, permission: approved } as Item, { kind: 'text', text: 'It’s running.' }])
  expect(rows().find((r) => r.textContent!.includes('Started subagent'))!.parentElement!.hasAttribute('data-quiet')).toBe(true)
})

// UI-14: the step row and the report card's heading said the same long task 80 px apart.
test('once its subagent reports, Started subagent stops saying the task; the report card says it', () => {
  const task = 'Look at the soil notes in the garden folder and report back which beds need compost'
  const spawn = tool('t1', 'mcp__kothar__spawn_subagent', `{"task":"${task}"}`, 'done', { input: { task }, output: '{"chatId":"w-42"}' })
  const started = () => rows().find((r) => r.textContent!.includes('Started subagent'))!
  const before: Item[] = [USER, { kind: 'text', text: 'Starting a subagent for this.' }, spawn, { kind: 'text', text: 'It will report back.' }]
  render(before)
  expect(started().textContent).toContain(task)
  // Another subagent's report doesn't count.
  render([...before, { kind: 'report', chatId: 'w-7', name: 'Other', task: 'Other', text: 'done' }])
  expect(started().textContent).toContain(task)
  render([...before, { kind: 'report', chatId: 'w-42', name: `${task.slice(0, 30)}…`, task, text: 'Here is what I found.' }])
  expect(started().textContent).toBe('Started subagent')
  expect(container.querySelector('[data-report-heading]')!.textContent).toContain(task)
  // Opened, the call's arguments still have the whole task.
  act(() => started().click())
  expect(container.querySelector('[data-testid="tool-arguments"]')!.textContent).toContain(task)
})

test('a call the space’s setting let through is an ordinary quiet step that says so opened; approved, denied and blocked ones keep their card and pill', () => {
  const asked = (toolId: string, outcome: 'allowed' | 'denied', auto: boolean) =>
    tool(toolId, 'Bash', `cmd ${toolId}`, outcome === 'denied' ? 'error' : 'done', {
      permission: { requestId: `r-${toolId}`, name: 'Bash', toolKind: 'shell', summary: `cmd ${toolId}`, input: {}, outcome, ...(auto && { auto: true as const }) },
    })
  const items = [USER, { kind: 'text', text: 'Running them.' } as Item, asked('a', 'allowed', true), { kind: 'text', text: 'Then.' } as Item, asked('b', 'allowed', false), { kind: 'text', text: 'And.' } as Item, asked('c', 'denied', true), REPLY]
  const verdicts = () => [...container.querySelectorAll('[data-verdict]')].map((v) => v.textContent)
  for (const how of [{ profile: 'allow-all' as const, allowAll: true }, {}]) {
    render(items, 'idle', how)
    expect(verdicts()).toEqual(['Approved', 'Blocked'])
    const row = (cmd: string) => rows().find((r) => r.textContent!.includes(cmd))!
    expect(['cmd a', 'cmd b', 'cmd c'].map((cmd) => !!row(cmd).closest('[data-quiet]'))).toEqual([true, false, false])
  }
  expect(container.textContent).not.toContain('Allowed automatically')
  act(() => rows().find((r) => r.textContent!.includes('cmd a'))!.click())
  expect(container.querySelector('[data-testid="tool-real-name"]')!.parentElement!.textContent).toBe('Bash · Allowed automatically')
})

test('a step row moves its chevron down onto its text’s lowercase, further for a mono tool name (P-04, measured in pixels)', () => {
  render([USER, { kind: 'text', text: 'First.' }, tool('t1', 'TodoWrite', 'ls'), { kind: 'text', text: 'Then.' }, tool('t3', 'Bash', 'ls'), { kind: 'text', text: 'Last.' }, tool('t2', 'mcp__kothar__spawn_subagent', '{}', 'done', { input: { task: 'x' } }), REPLY])
  const bash = rows().find((r) => r.textContent!.includes('TodoWrite'))!
  expect(bash.className).toContain('[--chevron-y:1.5px]')
  expect(bash.className).toContain('has-[>:nth-child(2).font-mono]:[--chevron-y:3px]')
  expect(bash.querySelector(':scope > :nth-child(2).font-mono')).not.toBeNull()
  // A command after plain words is mono too, but doesn't lead the row.
  expect(rows().find((r) => r.textContent!.includes('Ran'))!.querySelector(':scope > :nth-child(2).font-mono')).toBeNull()
  const started = rows().find((r) => r.textContent!.includes('Started subagent'))!
  expect(started.querySelector(':scope > .font-mono')).toBeNull()
  expect(bash.firstElementChild!.className).toContain('before:translate-y-(--chevron-y,0)')
})
