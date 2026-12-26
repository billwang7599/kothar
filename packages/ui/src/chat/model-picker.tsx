// The composer's model chip: the model's own name (never its engine, never cut short), plus the thinking level only
// when it isn't the one the model runs at by default. The level is picked in the model menu itself, in a row of choices
// under the models, so the composer's bottom row keeps one chip for both.
import { useContext, type KeyboardEvent } from 'react'
import { THINKING_LABELS, type ThinkingLevel } from '@kothar/core/shared'
import { focusOpenComposer } from '../composer-focus.ts'
import { Select } from '../controls.tsx'
import { ModelPickerContext } from '../engine-state.tsx'
import { SettingsLinkContext } from '../extension-links.ts'
import { MODEL_SEARCH, modelKey, type modelMenu } from '../state.ts'

type Menu = ReturnType<typeof modelMenu>

type Props = {
  menu: Menu
  disabled: boolean
  setModel: (key?: string, thinking?: ThinkingLevel) => void
}

/** The level the chip names: the picked one when it isn't the model's default, else none. */
const shownLevel = (menu: Pick<Menu, 'thinking' | 'levels' | 'defaultThinking'>) =>
  menu.thinking && menu.levels.length > 0 && menu.thinking !== menu.defaultThinking ? menu.thinking : undefined

// The last row's value, which no model has.
const TURN_ON = 'turn-on-an-engine'
/** The last row: the engines that are installed but off, named while they fit. */
const turnOnWords = (off: string[]) => `Turn on ${off.length > 2 ? 'another engine' : off.join(' or ')}…`

export function ModelPicker({ menu, disabled, setModel }: Props) {
  const { off, replying } = useContext(ModelPickerContext)
  const openSettings = useContext(SettingsLinkContext)
  if (!menu.value) return null
  const choice = menu.choices.find((c) => modelKey(c) === menu.value)
  const name = choice?.name ?? menu.value
  const level = shownLevel(menu)
  const thinking = menu.levels.length > 0 && menu.thinking ? `, thinking ${THINKING_LABELS[menu.thinking].toLowerCase()}` : ''
  return (
    <Select
      variant="quiet"
      label="Model"
      hint={disabled && replying ? 'You can switch when this reply ends' : `${choice?.label ?? name}${thinking}`}
      value={menu.value}
      disabled={disabled}
      options={[
        ...menu.choices.map((c) => ({ value: modelKey(c), label: c.label, rowLabel: c.name, group: c.group })),
        ...(off.length && openSettings ? [{ value: TURN_ON, label: turnOnWords(off) }] : []),
      ]}
      search={MODEL_SEARCH}
      onChange={(key) => key !== TURN_ON && setModel(key, menu.thinking)}
      // Settings opens once the menu has closed, so the two never fight over focus.
      afterPick={(key) => {
        if (key !== TURN_ON) return focusOpenComposer()
        openSettings?.('engines')
        return true
      }}
      face={
        <>
          {name}
          {level && <span className="text-faint"> · {THINKING_LABELS[level]}</span>}
        </>
      }
      footer={
        menu.levels.length > 0 && (
          <ThinkingChoice levels={menu.levels} value={menu.thinking} pick={(thinking) => setModel(menu.value, thinking)} />
        )
      }
    />
  )
}

/**
 * The model menu's thinking level: one row of choices, a radio group. Left and Right move and pick, as a set of radio
 * buttons does; the menu stays open, so the pick shows at once.
 */
function ThinkingChoice({ levels, value, pick }: { levels: ThinkingLevel[]; value?: ThinkingLevel; pick: (level: ThinkingLevel) => void }) {
  const at = value ? levels.indexOf(value) : -1
  const move = (e: KeyboardEvent<HTMLButtonElement>, from: number) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    e.stopPropagation()
    const next = (from + (e.key === 'ArrowRight' ? 1 : levels.length - 1)) % levels.length
    pick(levels[next]!)
    e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }
  return (
    <div role="radiogroup" aria-label="Thinking" className="flex flex-wrap items-center gap-2" data-thinking-choice>
      <span className="mr-auto pr-12 pl-8 text-xs text-faint" aria-hidden="true">
        Thinking
      </span>
      {levels.map((level, i) => {
        const on = level === value
        return (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (at < 0 && i === 0) ? 0 : -1}
            data-thinking={level}
            className={`h-22 rounded-sm px-8 text-sm whitespace-nowrap transition-[background-color,color] ${on ? 'bg-raised text-text shadow-raised' : 'text-muted hover:text-text'}`}
            onClick={() => pick(level)}
            onKeyDown={(e) => move(e, i)}
          >
            {THINKING_LABELS[level]}
          </button>
        )
      })}
    </div>
  )
}
