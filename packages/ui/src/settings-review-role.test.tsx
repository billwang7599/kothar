// @vitest-environment jsdom
// Second opinion's Review list sits in Settings → Models with the other lists, only while the extension is on.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { EngineInfo, ExtensionInfo, ModelLists } from '@kothar/core/shared'
import { SettingsDialog } from './settings.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const engine = (id: string, name: string, model: string): EngineInfo => ({
  id,
  name,
  enabled: true,
  installed: true,
  signedIn: true,
  thinking: ['low', 'high'],
  models: [{ id: model, label: model }],
})
const engines = [engine('claude-code', 'Claude Code', 'opus'), engine('codex', 'Codex', 'gpt')]
const lists: ModelLists = {
  chat: [{ engine: 'claude-code', model: 'opus', thinking: 'high' }],
  workers: [],
  review: [{ engine: 'codex', model: 'gpt', thinking: 'high' }],
}
// As the core sends Second opinion: its modelRoles only while it runs.
const secondOpinion = (on: boolean): ExtensionInfo => ({
  id: 'second-opinion',
  name: 'Second opinion',
  description: '',
  enabled: on,
  settings: [],
  values: {},
  ...(on && { modelRoles: [{ id: 'review', label: 'Review', description: 'Second opinions.' }] }),
})

const render = (on: boolean) =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SettingsDialog
              open
              page="models"
              openPage={() => {}}
              close={() => {}}
              engines={engines}
              accounts={[]}
              contextDefaults={{ agents: true, folders: true, files: true }}
              extensions={[secondOpinion(on)]}
              modelLists={lists}
              workFolder={{ defaultPath: '/garage/work', canSandbox: true }}
              chooseWorkFolder={() => {}}
              connected
              send={() => {}}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )

const dialog = () => document.querySelector('[role="dialog"]')!
const adds = () => [...dialog().querySelectorAll('button[aria-label^="Add a "]')].map((b) => b.getAttribute('aria-label'))

test('the Review list shows in Settings → Models, with its models, while Second opinion is on', () => {
  render(true)
  expect(adds()).toEqual(['Add a Chat model', 'Add a Subagents model', 'Add a Review model'])
  expect(dialog().querySelector('ol[aria-label="Review models"]')!.textContent).toContain('gpt · Codex')
  expect(dialog().textContent).toContain('From Second opinion')
})

test('the Review list is gone while Second opinion is off, its models kept', () => {
  render(false)
  expect(adds()).toEqual(['Add a Chat model', 'Add a Subagents model'])
  expect(dialog().querySelector('ol[aria-label="Review models"]')).toBeNull()
})
