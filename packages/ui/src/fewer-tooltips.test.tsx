// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Hint } from './controls.tsx'
import { Section, SettingRow } from './settings/rows.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const draw = (node: React.ReactNode) =>
  act(async () =>
    root.render(
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="always">
          <Tooltip.Provider delayDuration={0}>{node}</Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))))
const shownText = () => document.querySelector('[data-radix-popper-content-wrapper]')?.textContent ?? ''

// jsdom lays nothing out, so the name's widths say whether it's cut: 300 px of text in 120 px, or in 300 px.
const widths = (text: number) => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.name !== undefined ? text : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.name !== undefined ? 120 : 0
  })
}

const name = (
  <Hint text="storefront-checkout-refunds" whenCut>
    <span data-name style={{ overflow: 'hidden' }}>
      storefront-checkout-refunds
    </span>
  </Hint>
)

test('a cut name shows whole in a tooltip', async () => {
  widths(300)
  await draw(name)
  await act(async () => void host.querySelector('[data-name]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })))
  await settle()
  expect(shownText()).toBe('storefront-checkout-refunds')
})

test('a name that fits shows no tooltip', async () => {
  widths(100)
  await draw(name)
  await act(async () => void host.querySelector('[data-name]')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })))
  await settle()
  expect(shownText()).toBe('')
})

test('cut text gets no help cursor, since it explains nothing', async () => {
  await draw(name)
  const trigger = host.querySelector('[data-name]')!
  expect(trigger.hasAttribute('data-hint')).toBe(false)
  expect(trigger.hasAttribute('data-hint-cut')).toBe(true)
})

test("a Settings row's explanation is a line under its name, not a tooltip", async () => {
  await draw(<SettingRow name="Largest attachment" description="25 MB" hint="Bigger files are refused before they upload." />)
  const lines = [...host.querySelectorAll('[data-row-name] > *')].map((el) => el.textContent)
  expect(lines.at(-2)).toBe('25 MB')
  expect(lines.at(-1)).toBe('Bigger files are refused before they upload.')
  expect(host.querySelector('[data-hint]')).toBeNull()
})

test("a Settings section's explanation is a line under its title, not a tooltip", async () => {
  await draw(
    <Section title="Engines" hint="Kothar only starts the engines you turn on here." plain>
      <p>Claude Code</p>
    </Section>,
  )
  expect(host.querySelector('h3')!.textContent).toBe('Engines')
  expect(host.querySelector('[data-section-hint]')!.textContent).toBe('Kothar only starts the engines you turn on here.')
  expect(host.querySelector('[data-hint]')).toBeNull()
})

// Tooltips are short and late (DESIGN.md, When to use a tooltip): read from the source, so a new one can't slip by.
const sources = () => {
  const dir = fileURLToPath(new URL('.', import.meta.url))
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
  return files.map((f) => ({ file: f, text: readFileSync(join(dir, f), 'utf8') }))
}

test('the first tooltip waits 600 ms, so passing over things shows nothing', () => {
  const main = sources().find((s) => s.file === 'main.tsx')!.text
  expect(Number(/const HINT_DELAY_MS = (\d+)/.exec(main)?.[1])).toBeGreaterThanOrEqual(600)
})

test('a written-out tooltip is a few words, not a paragraph', () => {
  const long = sources().flatMap(({ file, text }) =>
    [...text.matchAll(/<Hint[^>]*?\btext="([^"]+)"/g)].map((m) => m[1]!).filter((t) => t.split(/\s+/).length > 8).map((t) => `${file}: ${t}`),
  )
  expect(long).toEqual([])
})

test('no plain element uses a native title tooltip, which can’t wait or glide', () => {
  const native = sources().flatMap(({ file, text }) =>
    [...text.matchAll(/<(span|div|p|button|a|li|label)\b[^>]*?\stitle=\{/g)].map((m) => `${file}: <${m[1]} title=…>`),
  )
  expect(native).toEqual([])
})
