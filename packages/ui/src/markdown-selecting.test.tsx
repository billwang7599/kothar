// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { expect, test, vi } from 'vitest'
import { Markdown } from './markdown.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// A code block that the selection touches carries data-selecting, so its corner buttons fade. selectionchange fires
// on every caret move (every keystroke in the message box), so it must not touch blocks the selection can't reach.

const CODE = (n: number) => `\`\`\`ts\nconst x${n} = ${n}\nconst y${n} = ${n}\n\`\`\``

function draw() {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider delayDuration={0}>
          <Markdown className="assistant" text={`First\n\n${CODE(1)}\n\nMiddle\n\n${CODE(2)}\n\nLast`} />
          <Markdown className="assistant" text={`Other row\n\n${CODE(3)}`} />
          <textarea aria-label="Message" defaultValue="typing here" />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  const blocks = [...host.querySelectorAll<HTMLElement>('.code-block')]
  const done = () => {
    act(() => root.unmount())
    host.remove()
  }
  return { host, blocks, done }
}
const changed = () => act(() => void document.dispatchEvent(new Event('selectionchange')))
const selectRange = (from: Node, to: Node) => {
  const range = document.createRange()
  range.setStartBefore(from)
  range.setEndAfter(to)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  changed()
}
const marks = (blocks: HTMLElement[]) => blocks.map((b) => b.hasAttribute('data-selecting'))

test('a selection across two blocks marks both, not a block in another row, and clearing it unmarks them', () => {
  const { host, blocks, done } = draw()
  expect(blocks).toHaveLength(3)
  const [first, , last] = host.querySelectorAll('.markdown')[0]!.querySelectorAll('p')
  expect(last?.textContent).toBe('Last')
  selectRange(first!, last!)
  expect(marks(blocks)).toEqual([true, true, false])
  // Inside one block's code: just that block.
  selectRange(blocks[1]!.querySelector('pre code')!, blocks[1]!.querySelector('pre code')!)
  expect(marks(blocks)).toEqual([false, true, false])
  // Only the block's language label, not its code: not marked.
  const label = blocks[0]!.querySelector('[data-code-label]')!
  selectRange(label, label)
  expect(marks(blocks)).toEqual([false, false, false])
  selectRange(blocks[2]!.querySelector('pre code')!, blocks[2]!.querySelector('pre code')!)
  expect(marks(blocks)).toEqual([false, false, true])
  document.getSelection()!.removeAllRanges()
  changed()
  expect(marks(blocks)).toEqual([false, false, false])
  done()
})

test('caret moves with nothing selected leave every block alone: no attribute is written or looked up', () => {
  const { host, blocks, done } = draw()
  const writes = blocks.flatMap((block) => [
    vi.spyOn(block, 'setAttribute'),
    vi.spyOn(block, 'removeAttribute'),
    vi.spyOn(block, 'toggleAttribute'),
    vi.spyOn(block, 'querySelector'),
  ])
  const box = host.querySelector('textarea')!
  box.focus()
  for (let i = 0; i < 20; i++) {
    box.setSelectionRange(i % 11, i % 11)
    changed()
  }
  for (const spy of writes) expect(spy).not.toHaveBeenCalled()
  // A real selection elsewhere (plain text) writes nothing either, as no block was or is marked.
  const plain = host.querySelector('.markdown p')!
  selectRange(plain, plain)
  for (const spy of writes.filter((_, i) => i % 4 !== 3)) expect(spy).not.toHaveBeenCalled()
  done()
})
