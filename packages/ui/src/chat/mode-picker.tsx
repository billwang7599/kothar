// The composer's mode picker: one menu, beside the thinking level, listing every mode extensions offer in this chat
// (Extension.composerToggles), such as Deep research and Plan first. It lists whatever the core sends, so a new
// extension's mode shows up without a change here. One mode at a time, for the next message only: the core turns any
// other off when one is picked, and back to none once a message takes it; the picker follows what the core says.
// Picking the picked mode again, or No mode, clears it. In a narrow composer (its @container) the trigger shows only
// the icon, with its name kept for screen readers and in the hover hint.
import { DropdownMenu } from 'radix-ui'
import type { ClientMessage, ComposerToggleInfo } from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { Icon } from '../panel-icons.tsx'

// A mode's icon at the composer's size; no mode picked shows three sliders.
function ModeIcon({ icon }: { icon: NonNullable<ComposerToggleInfo['icon']> | 'none' }) {
  return <Icon icon={icon === 'none' ? 'sliders' : icon} size={14} />
}

// Below this composer width, the trigger drops its visible label (kept for screen readers).
export const COLLAPSED_LABEL = 'truncate @max-[600px]:sr-only'
const NONE = 'Mode'
const NONE_HINT = 'Mode for your next message'

const ITEM =
  'flex min-h-26 cursor-default items-center gap-8 rounded-sm py-4 pr-12 pl-8 text-sm outline-none data-disabled:text-faint data-highlighted:bg-raised'

type Props = {
  modes: readonly ComposerToggleInfo[]
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
}

const keyOf = (m: ComposerToggleInfo) => `${m.extension}\n${m.id}`

export function ModePicker({ modes, chatId, disabled, send }: Props) {
  if (!modes.length) return null
  // The core keeps at most one on; should two ever arrive on, the first wins here.
  const picked = modes.find((m) => m.on)
  const set = (mode: ComposerToggleInfo, on: boolean) =>
    send({ type: 'extension.toggle', chatId, extension: mode.extension, toggle: mode.id, on })
  const label = picked?.label ?? NONE
  // The hint always names the mode, as the label may be hidden.
  const said = picked ? (picked.activeHint ?? picked.hint) : undefined
  const hint = !picked ? NONE_HINT : said && !said.toLowerCase().includes(picked.label.toLowerCase()) ? `${picked.label}: ${said}` : (said ?? picked.label)
  return (
    <DropdownMenu.Root modal={false}>
      <Hint text={hint}>
        <DropdownMenu.Trigger asChild disabled={disabled}>
          <button
            type="button"
            aria-label={picked ? `Mode: ${picked.label}` : NONE_HINT}
            data-mode-picker={picked ? keyOf(picked) : ''}
            className={`flex h-26 max-w-180 min-w-0 shrink-0 items-center gap-6 rounded border pr-6 pl-8 text-sm whitespace-nowrap transition-[background-color,border-color,color,box-shadow] @max-[600px]:pr-4 @max-[600px]:pl-5 disabled:cursor-default disabled:opacity-50 data-[state=open]:border-border max-[900px]:max-w-150 ${
              picked
                ? 'border-accent/40 bg-accent/10 text-accent'
                : 'border-transparent text-muted enabled:hover:border-border enabled:hover:text-text enabled:hover:shadow-raised data-[state=open]:text-text'
            }`}
          >
            <ModeIcon icon={picked?.icon ?? 'none'} />
            <span className={COLLAPSED_LABEL}>{label}</span>
            <svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" aria-hidden="true" className="shrink-0 text-faint @max-[600px]:hidden">
              <path d="M1 1l4 4 4-4" strokeWidth="1.5" />
            </svg>
          </button>
        </DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          side="top"
          sideOffset={4}
          collisionPadding={8}
          className="z-40 flex max-w-[min(320px,calc(100vw-16px))] min-w-180 flex-col rounded-lg border bg-panel p-4 text-text shadow-floating outline-none"
        >
          <DropdownMenu.Label className="flex h-22 items-center px-8 text-xs text-faint">For your next message</DropdownMenu.Label>
          <DropdownMenu.Item className={ITEM} data-mode="" onSelect={() => picked && set(picked, false)}>
            <span className="w-12 shrink-0 text-accent">{picked ? '' : '✓'}</span>
            <span className="text-muted">
              <ModeIcon icon="none" />
            </span>
            No mode
          </DropdownMenu.Item>
          {modes.map((mode) => {
            const on = mode === picked
            return (
              <DropdownMenu.Item key={keyOf(mode)} className={ITEM} data-mode={keyOf(mode)} onSelect={() => set(mode, !on)}>
                <span className="w-12 shrink-0 self-start pt-2 text-accent">{on ? '✓' : ''}</span>
                <span className="self-start pt-2 text-muted">{mode.icon ? <ModeIcon icon={mode.icon} /> : <span className="block w-14" />}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{mode.label}</span>
                  {mode.hint && <span className="text-xs whitespace-normal text-muted">{mode.hint}</span>}
                </span>
              </DropdownMenu.Item>
            )
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
