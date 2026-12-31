// The message box's +, at every width: files to attach, then every mode extensions offer in this chat
// (Extension.composerToggles), such as Deep research and Plan first. It lists whatever the core sends, so a new
// extension's mode shows up without a change here. One mode at a time, for the next message only: the core turns any
// other off when one is picked, and back to none once a message takes it; the box follows what the core says. The
// picked one shows beside the + as a chip with its name and ×; picking it again clears it too.
import type { ComposerToggleInfo } from '@kothar/core/shared'
import { focusOpenComposer } from '../composer-focus.ts'
import { Hint } from '../controls.tsx'
import { Menu, TRIGGER_IDLE } from '../menu.tsx'
import { Icon } from '../panel-icons.tsx'
import { Text } from '../text-row.tsx'
import { PaperclipIcon } from './attachments.tsx'

type Props = {
  modes?: readonly ComposerToggleInfo[]
  disabled: boolean
  setMode: (mode: ComposerToggleInfo, on: boolean) => void
}

const keyOf = (m: ComposerToggleInfo) => `${m.extension}\n${m.id}`
// The core keeps at most one on; should two ever arrive on, the first wins here.
const pickedOf = (modes: Props['modes']) => modes?.find((m) => m.on)

export function PlusMenu({ modes = [], disabled, setMode, canAttach, attach }: Props & { canAttach: boolean; attach: () => void }) {
  const picked = pickedOf(modes)
  return (
    <Menu
      hint={modes.length ? 'Attach files, pick a mode' : 'Attach files'}
      // Outside the box: above it, the tooltip covered the placeholder and what's typed.
      hintSide="left"
      side="top"
      wide
      afterPick={focusOpenComposer}
      items={[
        { label: 'Attach files…', icon: <PaperclipIcon />, disabled: !canAttach, run: attach },
        ...(modes.length ? [{ type: 'separator' } as const, { type: 'heading', label: 'For your next message' } as const] : []),
        ...modes.map((mode) => ({
          label: mode.label,
          checked: mode === picked,
          icon: mode.icon ? <Icon icon={mode.icon} size={14} /> : null,
          ...(mode.hint && { detail: mode.hint }),
          disabled,
          data: { 'data-mode': keyOf(mode) },
          run: () => setMode(mode, mode !== picked),
        })),
      ]}
    >
      <button type="button" aria-label="Attach files or pick a mode" className={`grid size-26 shrink-0 place-items-center rounded touch-hit ${TRIGGER_IDLE}`} data-composer-more>
        <Icon icon="plus" size={14} />
      </button>
    </Menu>
  )
}

export function ModeChip({ modes, disabled, setMode }: Props) {
  const mode = pickedOf(modes)
  if (!mode) return null
  return (
    <span role="group" aria-label="Mode for your next message" className="flex h-26 shrink-0 items-center rounded bg-accent/8 pl-8 text-sm text-accent" data-mode-chip={keyOf(mode)}>
      <Hint text={mode.activeHint ?? mode.hint}>
        <span className="flex items-center gap-6">
          {/* Its name says it; without the icon the chip shares a phone's row with the model and Send. */}
          {mode.icon && (
            <span className="@max-[480px]:hidden">
              <Icon icon={mode.icon} size={14} />
            </span>
          )}
          <Text kind="value">{mode.label}</Text>
        </span>
      </Hint>
      <Hint text="Turn off">
        <button
          type="button"
          aria-label={`Turn off ${mode.label}`}
          disabled={disabled}
          className="grid size-26 place-items-center rounded hover:bg-accent/10 disabled:opacity-50"
          onClick={() => {
            setMode(mode, false)
            // The button goes with the mode.
            focusOpenComposer()
          }}
        >
          <Icon icon="close" size={14} />
        </button>
      </Hint>
    </span>
  )
}
