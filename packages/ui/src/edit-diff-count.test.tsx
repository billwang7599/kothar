// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { DiffCounts } from './chat/edit-diff.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Edit rows share one number formatter (a new one per row cost 26 ms at startup) and count lines as before.

afterEach(() => {
  document.body.replaceChildren()
})

test('edit rows count lines as before: grouped thousands in en-US', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(<DiffCounts diffs={[{ path: 'a.ts', added: 12345, removed: 1, text: '' } as never]} />))
  expect(host.querySelector('.sr-only')!.textContent).toBe('12,345 lines added, 1 removed')
  act(() => root.unmount())
})
