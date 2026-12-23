// @vitest-environment jsdom
// A card's height spring after a click's answer starts as the new content lands, before the browser lays the frame out
// and reports sizes. Started from the size report it changed the chat's rows mid-report: Safari's "ResizeObserver loop"
// error on every plan Approve.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { ExtensionViewer as LateExtensionViewer } from '../extension-viewer.tsx'
import { stubResizeObserver } from '../test-layout.ts'
import { noteViewKey } from '../state.ts'
import { NoteView } from './note-view.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Extension panels load late (extension-viewer.tsx); these tests draw them with their code already in.
beforeAll(async () => void (await LateExtensionViewer.late.start()))

let root: Root
let container: HTMLElement
// The body's height, as a browser would lay it out: tall with the plan's steps, short once it folds.
let bodyPx = 400
const animate = vi.fn((_frames: Keyframe[], _options?: KeyframeAnimationOptions) => ({ finished: Promise.resolve() }))
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  bodyPx = 400
  animate.mockClear()
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('note-view-body') ? bodyPx : bodyPx + 24
  })
  Object.assign(HTMLElement.prototype, { animate })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (HTMLElement.prototype as { animate?: unknown }).animate
})

const tall: ExtensionView = { type: 'stack', children: [{ type: 'heading', text: 'Plan' }, { type: 'button', label: 'Approve', action: { name: 'approve' } }] }
const short: ExtensionView = { type: 'stack', children: [{ type: 'heading', text: 'Plan approved' }] }

const show = (view: ExtensionView) =>
  act(() =>
    root.render(
      <Tooltip.Provider delayDuration={0}>
        <NoteView
          chatId="c"
          extension="plan"
          view={{ id: 'card', key: 'k' }}
          text="Plan"
          offered={[{ extension: 'plan', id: 'card' }]}
          views={{ [noteViewKey('c', 'plan', 'card', 'k')]: { view } }}
          connected
          send={() => {}}
        />
      </Tooltip.Provider>,
    ),
  )

const heightSlides = () => animate.mock.calls.filter(([frames]) => JSON.stringify(frames).includes('height'))

test('the spring starts as the answer lands, from the old height, before any size report', async () => {
  const layout = stubResizeObserver()
  show(tall)
  await layout()
  act(() => container.querySelector<HTMLButtonElement>('button')!.click())
  // The answer: the card folds. The browser hasn't laid out or reported sizes yet; mutations have been delivered.
  bodyPx = 160
  show(short)
  await act(async () => {})
  expect(heightSlides()).toHaveLength(1)
  expect(heightSlides()[0]![0]).toEqual([{ height: '424px' }, { height: '184px' }])
  // The size report that follows finds nothing new to spring.
  await layout()
  expect(heightSlides()).toHaveLength(1)
})

test('a size change no mutation made (a picture loading in) still springs, from the size report', async () => {
  const layout = stubResizeObserver()
  show(tall)
  await layout()
  act(() => container.querySelector<HTMLButtonElement>('button')!.click())
  await act(async () => {})
  bodyPx = 520
  await layout()
  expect(heightSlides()).toHaveLength(1)
  expect(heightSlides()[0]![0]).toEqual([{ height: '424px' }, { height: '544px' }])
})

test('without a click, the card changes size without a spring', async () => {
  const layout = stubResizeObserver()
  show(tall)
  await layout()
  bodyPx = 160
  show(short)
  await layout()
  expect(heightSlides()).toHaveLength(0)
})
