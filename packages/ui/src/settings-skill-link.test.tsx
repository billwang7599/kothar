// @vitest-environment jsdom
// Settings → Skills lists the skills, each with its switch. Clicking a row (or Enter on it) opens the Marketplace on that
// skill's pane, by its kothar:marketplace/skill/<id> link; only the switch turns it on or off. A skill that's gone by
// then opens the Skills list, and a link of any other shape is plain. Esc goes back to Settings with focus on the row.
// The dialogs are wired here as main.tsx wires them (openMarketplace with an id, closeMarketplace).
import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { MarketplaceLinkContext } from './extension-links.ts'
import { MarketplaceDialog } from './marketplace.tsx'
import { SettingsDialog, type SettingsPage } from './settings.tsx'
import { startAppearance } from './themes.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let narrow = false

beforeEach(() => {
  narrow = false
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width') ? narrow : true, addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  startAppearance()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

// A row as the Skills extension draws it in Settings: its link, and its switch.
const row = (id: string, label: string, url = `kothar:marketplace/skill/${id}`): ExtensionListItem => ({
  key: id,
  label,
  url,
  button: { label, switch: true, pressed: true, action: { name: 'off', value: id } },
})

const skillsWith = (rows: ExtensionListItem[], more: ExtensionView[] = []): ExtensionInfo => ({
  id: 'skills',
  name: 'Skills',
  description: 'Saved instructions',
  enabled: true,
  settings: [],
  values: {},
  settingsView: { view: { type: 'stack', children: [{ type: 'text', text: '2 skills, 2 on' }, { type: 'list', label: 'Your skills', items: rows }, ...more] } },
  market: {
    kind: 'skill',
    items: [
      { id: 'pdf-tools', name: 'PDF tools', description: 'Reads PDFs', installed: true },
      { id: 'tidy-imports', name: 'Tidy imports', description: 'Sorts imports', installed: true },
    ],
  },
})

const sent: ClientMessage[] = []

// Settings and the Marketplace, handing over as main.tsx does.
function App({ skills }: { skills: ExtensionInfo }) {
  const [settingsOpen, setSettingsOpen] = useState(true)
  const [back, setBack] = useState<boolean | string>(false)
  const [marketplace, setMarketplace] = useState(false)
  const [kind, setKind] = useState<'tool' | 'skill'>()
  const [id, setId] = useState<string>()
  const backTo = useRef<string | undefined>(undefined)
  const [fromSettings, setFromSettings] = useState(false)
  const openMarketplace = (k?: 'tool' | 'skill', i?: string) => {
    setKind(k)
    setId(i)
    backTo.current = i && `kothar:marketplace/${k}/${i}`
    setFromSettings(settingsOpen)
    setSettingsOpen(false)
    setBack(false)
    setMarketplace(true)
  }
  return (
    <MarketplaceLinkContext.Provider value={openMarketplace}>
      <SettingsDialog
        open={settingsOpen}
        back={back}
        page={'extension:skills' as SettingsPage}
        openPage={() => {}}
        close={() => setSettingsOpen(false)}
        engines={[]}
        accounts={[]}
        extensions={[skills]}
        modelLists={{ chat: [], planning: [], searching: [], workers: [] }}
        workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
        chooseWorkFolder={() => {}}
        connected
        send={(m) => sent.push(m)}
        openMarketplace={openMarketplace}
      />
      <MarketplaceDialog
        open={marketplace}
        startKind={kind}
        startId={id}
        close={() => {
          setMarketplace(false)
          setId(undefined)
          if (fromSettings) {
            setBack(backTo.current ?? true)
            setSettingsOpen(true)
          }
          setFromSettings(false)
        }}
        market={{ marketFailures: {}, themes: [], installed: [], extensions: [skills] }}
        catalogOn={false}
        connected
        send={() => {}}
      />
    </MarketplaceLinkContext.Provider>
  )
}

async function render(rows = [row('pdf-tools', 'PDF tools'), row('tidy-imports', 'Tidy imports')], more: ExtensionView[] = []) {
  sent.length = 0
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <App skills={skillsWith(rows, more)} />
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  await vi.waitFor(() => expect(skillRow(rows[0]!.label) ?? plainRow(rows[0]!.label)).not.toBeNull())
}

// A closing dialog hands focus back on the next tick (Radix's focus scope): wait for that queued work.
const tick = () => act(() => new Promise<void>((done) => setTimeout(done)))
const popup = (id: string) => document.querySelector<HTMLElement>(`[data-popup="${id}"]`)
const skillRow = (label: string) =>
  [...(popup('settings')?.querySelectorAll<HTMLButtonElement>('button[data-row]') ?? [])].find((b) => b.textContent === label) ?? null
const plainRow = (label: string) => [...(popup('settings')?.querySelectorAll<HTMLElement>('li') ?? [])].find((li) => li.textContent?.includes(label)) ?? null
const pane = (name: string) => popup('marketplace')?.querySelector<HTMLElement>(`article[aria-label="${name}"]`) ?? null
const selectedOption = () => popup('marketplace')?.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('aria-label')
const escape = () =>
  act(() => {
    ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })

test("clicking a skill's row opens the Marketplace on that skill, its pane showing", async () => {
  await render()
  act(() => skillRow('Tidy imports')!.click())
  await vi.waitFor(() => expect(pane('Tidy imports')).not.toBeNull())
  expect(popup('settings')).toBeNull()
  expect(selectedOption()).toBe('Tidy imports')
  // Opening a page changes nothing: no action went to the extension.
  expect(sent.filter((m) => m.type === 'extension.settingsView.action')).toEqual([])
})

test('narrow, it opens straight on the pane, not on the list', async () => {
  narrow = true
  await render()
  act(() => skillRow('Tidy imports')!.click())
  await vi.waitFor(() => expect(pane('Tidy imports')).not.toBeNull())
  expect(pane('Tidy imports')!.closest('.max-\\[720px\\]\\:hidden')).toBeNull()
})

test("the row's switch only flips the switch: nothing opens", async () => {
  await render()
  // The row itself opens the skill (the next tests); its switch is apart from it.
  expect(skillRow('Tidy imports')).not.toBeNull()
  const toggle = popup('settings')!.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Tidy imports"]')!
  act(() => toggle.click())
  await tick()
  expect(popup('marketplace')).toBeNull()
  expect(popup('settings')).not.toBeNull()
  expect(sent).toContainEqual(expect.objectContaining({ type: 'extension.settingsView.action', extensionId: 'skills', action: { name: 'off', value: 'tidy-imports' } }))
})

test('a link whose id is any other shape is plain text, on a row or as a link: nothing to click', async () => {
  const bad = ['kothar:marketplace/skill/Tidy_Imports', 'kothar:marketplace/skill/%2e%2e', 'kothar:marketplace/skill/a/b', 'kothar:marketplace/skill/', 'kothar:marketplace/skill/-x', 'kothar:marketplace/tool/x']
  const links = bad.map((url, i): ExtensionView => ({ type: 'link', text: `Link ${i}`, url }))
  await render([row('tidy-imports', 'Tidy imports'), ...bad.map((url, i) => row(`bad-${i}`, `Bad ${i}`, url))], [...links, { type: 'link', text: 'Good link', url: 'kothar:marketplace/skill/pdf-tools' }])
  // The good row and link open the skill; the others are plain.
  expect(skillRow('Tidy imports')).not.toBeNull()
  const page = popup('settings')!
  const link = (text: string) => [...page.querySelectorAll('a, button, span')].find((el) => el.textContent === text)!
  expect(link('Good link').tagName).toBe('BUTTON')
  for (let i = 0; i < bad.length; i++) {
    expect(skillRow(`Bad ${i}`)).toBeNull()
    expect(plainRow(`Bad ${i}`)).not.toBeNull()
    expect(link(`Link ${i}`).tagName).toBe('SPAN')
  }
  act(() => (link('Good link') as HTMLButtonElement).click())
  await vi.waitFor(() => expect(pane('PDF tools')).not.toBeNull())
})

test('a skill gone by the time its row is clicked opens the Skills list, with no error and no empty pane', async () => {
  narrow = true
  await render([row('renamed-away', 'Renamed away'), row('tidy-imports', 'Tidy imports')])
  act(() => skillRow('Renamed away')!.click())
  await vi.waitFor(() => expect(popup('marketplace')).not.toBeNull())
  const list = popup('marketplace')!.querySelector('[role="listbox"]')!
  // The list shows (not pushed aside by a pane), with the skills there are.
  expect(list.closest('.max-\\[720px\\]\\:hidden')).toBeNull()
  expect([...list.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('aria-label'))).toEqual(['PDF tools', 'Tidy imports'])
  expect(popup('marketplace')!.querySelector('[role="alert"]')).toBeNull()
})

test('Esc goes back to the same Settings page, with focus on the row that opened it', async () => {
  await render()
  skillRow('Tidy imports')!.focus()
  act(() => skillRow('Tidy imports')!.click())
  await vi.waitFor(() => expect(pane('Tidy imports')).not.toBeNull())
  await tick()
  escape()
  await vi.waitFor(() => expect(popup('marketplace')).toBeNull())
  await tick()
  expect(popup('settings')).not.toBeNull()
  expect(document.activeElement).toBe(skillRow('Tidy imports'))
})
