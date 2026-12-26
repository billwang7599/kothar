// The composer's mode picker: one menu, beside the thinking level, listing every mode extensions offer in this chat
// (Extension.composerToggles), such as Deep research and Plan first. It lists whatever the core sends, so a new
// extension's mode shows up without a change here. One mode at a time, for the next message only: the core turns any
// other off when one is picked, and back to none once a message takes it; the picker follows what the core says.
// Picking the picked mode again, or No mode, clears it. The trigger is only an icon, with no box: the mode's own icon in
// the accent colour while one is on, else quiet sliders. Its name is kept for screen readers and in the hover hint.
import type { ClientMessage, ComposerToggleInfo } from '@kothar/core/shared'
import { focusOpenComposer } from '../composer-focus.ts'
import { Menu, TRIGGER_IDLE } from '../menu.tsx'
import { Icon } from '../panel-icons.tsx'

// A mode's icon at the composer's size; no mode picked shows three sliders.
function ModeIcon({ icon }: { icon: NonNullable<ComposerToggleInfo['icon']> | 'none' }) {
  return <Icon icon={icon === 'none' ? 'sliders' : icon} size={14} />
}

const NONE = 'Mode'
const NONE_HINT = 'Mode for your next message'

type Props = {
  modes: readonly ComposerToggleInfo[]
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
  /** Extra classes on the trigger, such as hiding it in a narrow box, where the composer's ⋯ menu lists the modes. */
  className?: string
}

const keyOf = (m: ComposerToggleInfo) => `${m.extension}\n${m.id}`

export function ModePicker({ modes, chatId, disabled, send, className = '' }: Props) {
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
    <Menu
      hint={hint}
      disabled={disabled}
      align="end"
      side="top"
      wide
      afterPick={focusOpenComposer}
      items={[
        { type: 'heading', label: 'For your next message' },
        {
          label: 'No mode',
          checked: !picked,
          icon: <ModeIcon icon="none" />,
          data: { 'data-mode': '' },
          run: () => picked && set(picked, false),
        },
        ...modes.map((mode) => ({
          label: mode.label,
          checked: mode === picked,
          icon: mode.icon ? <ModeIcon icon={mode.icon} /> : null,
          ...(mode.hint && { detail: mode.hint }),
          data: { 'data-mode': keyOf(mode) },
          run: () => set(mode, mode !== picked),
        })),
      ]}
    >
      <button
        type="button"
        aria-label={picked ? `Mode: ${picked.label}` : NONE_HINT}
        data-mode-picker={picked ? keyOf(picked) : ''}
        className={`grid size-26 shrink-0 place-items-center rounded transition-[background-color,color] disabled:cursor-default disabled:opacity-50 ${
          picked
            ? 'bg-accent/10 text-accent'
            : TRIGGER_IDLE
        } ${className}`}
      >
        <ModeIcon icon={picked?.icon ?? 'none'} />
        <span className="sr-only">{label}</span>
      </button>
    </Menu>
  )
}
