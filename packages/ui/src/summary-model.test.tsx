// @vitest-environment jsdom
// Settings → Engines → Models → Summaries: the model that writes memory summaries, the cheapest unless picked.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, EngineInfo, MemorySettings } from '@kothar/core/shared'
import { SummaryModelRow } from './settings/models.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const engine = (id: string, name: string, models: [string, string][], extra: Partial<EngineInfo> = {}): EngineInfo => ({
  id,
  name,
  enabled: true,
  installed: true,
  signedIn: true,
  completes: true,
  models: models.map(([m, label]) => ({ id: m, label })),
  ...extra,
})
const CLAUDE = engine('claude-code', 'Claude Code', [['claude-opus-5-5', 'Opus 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']])
const CODEX = engine('codex', 'Codex', [['gpt-6', 'GPT-6'], ['gpt-6-luna', 'GPT-6 Luna']])
const ACP = engine('acp-x', 'X', [['x-1', 'X 1']], { completes: undefined })

function renderRow(memory: MemorySettings, engines = [CLAUDE, CODEX, ACP]) {
  const sent: ClientMessage[] = []
  act(() =>
    root.render(
      <Tooltip.Provider>
        <SummaryModelRow engines={engines} memory={memory} connected send={(m) => sent.push(m)} />
      </Tooltip.Provider>,
    ),
  )
  return sent
}

const trigger = () => container.querySelector<HTMLButtonElement>('button[aria-label="Model for summaries"]')!
const openMenu = async () => {
  act(() => trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await act(() => new Promise((r) => setTimeout(r, 20)))
}
const options = () => [...document.querySelectorAll('[role="option"]')]
const warning = () => container.querySelector('[role="status"]')?.textContent

test('by default it shows the cheapest model available, by name, and offers only engines that can write summaries', async () => {
  renderRow({})
  expect(trigger().textContent).toContain('Cheapest available (Haiku 5.5)')
  expect(warning()).toBeUndefined()
  await openMenu()
  const labels = options().map((o) => o.textContent!.replace('✓', ''))
  expect(labels[0]).toBe('Cheapest available (Haiku 5.5)')
  // Under its engine's heading a row says only the model.
  expect(labels).toContain('GPT-6')
  expect(labels.some((l) => l.includes(' · '))).toBe(false)
  expect(labels.some((l) => l.includes('X 1'))).toBe(false)
})

test('picking a model saves it, and picking Cheapest available clears it', async () => {
  const sent = renderRow({})
  await openMenu()
  const gpt = options().find((o) => o.textContent!.replace('✓', '') === 'GPT-6')!
  act(() => gpt.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })))
  act(() => (gpt as HTMLElement).click())
  expect(sent.at(-1)).toEqual({ type: 'memory.set', engine: 'codex', model: 'gpt-6' })

  const again = renderRow({ engine: 'codex', model: 'gpt-6' })
  expect(trigger().textContent).toContain('GPT-6')
  await openMenu()
  const cheapest = options()[0]!
  act(() => cheapest.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })))
  act(() => (cheapest as HTMLElement).click())
  expect(again.at(-1)).toEqual({ type: 'memory.set' })
})

test("a saved pick that can't run warns inline and says the cheapest runs instead", () => {
  renderRow({ engine: 'codex', model: 'gpt-6' }, [CLAUDE, { ...CODEX, enabled: false }])
  expect(warning()).toBe("GPT-6 · Codex can't run now, so summaries use Haiku 5.5.")
  expect(trigger().textContent).toContain("can't run")

  renderRow({ engine: 'codex', model: 'gpt-5' }, [{ ...CLAUDE, enabled: false }, CODEX])
  expect(warning()).toBe("gpt-5 · Codex can't run now, so summaries use GPT-6 Luna.")
})
