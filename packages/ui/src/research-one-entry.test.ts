// @vitest-environment jsdom
import { expect, test } from 'vitest'
import type { PanelTab } from '@kothar/core/shared'
import { arrange, movePanel, reloadSides, sideItems } from './panel-sides.ts'

const panels: PanelTab[] = [
  { extension: 'deep-research', id: 'report', title: 'Research report', icon: 'file', placement: 'dock', tab: false },
  { extension: 'deep-research', id: 'history', title: 'Research', icon: 'search', placement: 'popup', shortcut: 'Mod+Shift+D', launcher: true },
  { extension: 'plan', id: 'plan', title: 'Plan', icon: 'checklist' },
]
const ids = (side: { id: string }[]) => side.map((i) => i.id)
const OLD = ['extension:deep-research/research', 'extension:deep-research/read']

test('Research has one icon, its launcher', () => {
  const items = sideItems(panels, true, true).filter((i) => i.label.startsWith('Research'))
  expect(items).toEqual([{ id: 'extension:deep-research/history', label: 'Research', icon: 'search', kind: 'launcher', home: 'left' }])
})

test('saved places for the old Research tab and report popup are ignored, and the icons around them keep theirs', () => {
  const saved = { left: [OLD[0]!, 'extension:plan/plan'], right: ['extension:deep-research/history', ...OLD] }
  const sides = arrange(sideItems(panels, true, true), saved)
  expect(ids(sides.left)).toEqual(['extension:plan/plan'])
  expect(ids(sides.right)).toEqual(['context', 'extension:deep-research/history'])
})

test('moving an icon with the old ids still saved works, and keeps them out of sight', () => {
  localStorage.setItem('kothar.panelSides', JSON.stringify({ left: [], right: OLD }))
  reloadSides()
  const items = sideItems(panels, true, true)
  expect(() => movePanel(items, 'extension:deep-research/history', 'right', 0)).not.toThrow()
  const sides = arrange(items)
  expect(ids(sides.right).at(-1)).toBe('extension:deep-research/history')
  expect([...ids(sides.left), ...ids(sides.right)].filter((id) => OLD.includes(id))).toEqual([])
  localStorage.clear()
  reloadSides()
})
