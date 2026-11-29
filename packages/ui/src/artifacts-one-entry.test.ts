// @vitest-environment jsdom
import { expect, test } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import { arrange, movePanel, reloadSides, sideItems } from './panel-sides.ts'

const panels: PanelTab[] = [
  { extension: 'artifacts', id: 'artifacts', title: 'Artifacts', icon: 'layers', placement: 'dock', tab: false },
  { extension: 'artifacts', id: 'library', title: 'Artifacts', icon: 'layers', placement: 'popup', shortcut: 'Mod+Shift+A', launcher: true },
  { extension: 'plan', id: 'plan', title: 'Plan', icon: 'checklist' },
]
const ids = (side: { id: string }[]) => side.map((i) => i.id)

test('Artifacts has one icon, its launcher', () => {
  const items = sideItems(panels, true, true).filter((i) => i.label === 'Artifacts')
  expect(items).toEqual([{ id: 'extension:artifacts/library', label: 'Artifacts', icon: 'layers', kind: 'launcher', home: 'left' }])
})

test('a saved place for the old Artifacts tab is ignored, and the icons around it keep theirs', () => {
  const saved = { left: ['extension:artifacts/list', 'extension:plan/plan'], right: ['extension:artifacts/library', 'extension:artifacts/list'] }
  const sides = arrange(sideItems(panels, true, true), saved)
  expect(ids(sides.left)).toEqual(['extension:plan/plan'])
  expect(ids(sides.right)).toEqual(['context', 'extension:artifacts/library'])
})

test('moving an icon with the old tab id still saved works, and keeps the old id out of sight', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: [], right: ['extension:artifacts/list'] }))
  reloadSides()
  const items = sideItems(panels, true, true)
  expect(() => movePanel(items, 'extension:artifacts/library', 'right', 0)).not.toThrow()
  const sides = arrange(items)
  expect(ids(sides.right).at(-1)).toBe('extension:artifacts/library')
  expect([...ids(sides.left), ...ids(sides.right)]).not.toContain('extension:artifacts/list')
  localStorage.clear()
  reloadSides()
})
