import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { Button, Hint, Select } from './controls.tsx'

type SortNode = Extract<ExtensionView, { type: 'sort' }>
type Act = (action: ExtensionAction) => void

/**
 * How a library popup's side list is ordered: a "Sort by" select and, beside it, an arrow that flips the direction. The
 * one control every list with an order uses, so Research, Notes and Artifacts read the same. The direction's name
 * ("Newest first", "A to Z") is the arrow's hint; a newly picked option starts in its own first direction.
 */
export function SortControl({ node, act }: { node: SortNode; act: Act }) {
  const option = node.options.find((o) => o.value === node.value) ?? node.options[0]
  if (!option) return null
  const name = node.direction === 'asc' ? option.asc : option.desc
  const flipped = node.direction === 'asc' ? option.desc : option.asc
  return (
    <div role="group" aria-label="Sort" className="flex shrink-0 items-center gap-2" data-sort>
      <span className="pl-2 text-sm text-faint" aria-hidden="true">
        Sort by
      </span>
      <Select
        variant="chip"
        label="Sort by"
        value={option.value}
        options={node.options.map((o) => ({ value: o.value, label: o.label }))}
        onChange={(by) => {
          if (by === option.value) return
          const next = node.options.find((o) => o.value === by)
          act({ name: node.action, value: { by, direction: next?.first ?? 'desc' } })
        }}
      />
      <Hint text={`${name}. Click for ${flipped.toLowerCase()}`}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={name}
          data-direction={node.direction}
          onClick={() => act({ name: node.action, value: { by: option.value, direction: node.direction === 'asc' ? 'desc' : 'asc' } })}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            {node.direction === 'asc' ? <path d="M8 13V3M4 7l4-4 4 4" /> : <path d="M8 3v10M4 9l4 4 4-4" />}
          </svg>
        </Button>
      </Hint>
    </div>
  )
}
