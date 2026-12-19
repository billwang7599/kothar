import { useState, type KeyboardEvent } from 'react'
import { Button, confirm, GROUP, showToast, useEscCancels } from './controls.tsx'
import { settingAnchor } from './settings/search.ts'
import {
  availableHere,
  bindingOf,
  conflictsOf,
  formatBinding,
  isCustom,
  refusal,
  resetAllBindings,
  resetBinding,
  setBinding,
  shortcutActions,
  useBindings,
  type Binding,
} from './shortcuts.ts'

/** Keys shown as small caps, the way menus and the search palette show them. */
export function Keys({ binding, className = '' }: { binding: Binding | null; className?: string }) {
  if (!binding) return <span className={`text-sm text-faint ${className}`}>None</span>
  return <kbd className={`font-sans text-sm tracking-[0.06em] text-muted ${className}`}>{formatBinding(binding)}</kbd>
}

/** Keys a view handles itself, listed so they can be found, under where they work. */
const FIXED_KEYS: { where: string; keys: { label: string; keys: Binding }[] }[] = [
  {
    where: 'In a diff, while it has the focus.',
    keys: [
      { label: 'Next problem', keys: 'N' },
      { label: 'Previous problem', keys: 'Shift+N' },
      { label: 'Mark the file viewed, or not', keys: 'V' },
    ],
  },
  {
    where: 'In the find bar.',
    keys: [
      { label: 'Next match', keys: 'Enter' },
      { label: 'Previous match', keys: 'Shift+Enter' },
    ],
  },
  {
    where: 'On a space, a group or a row in a sidebar.',
    keys: [
      { label: 'Move up', keys: 'Alt+ArrowUp' },
      { label: 'Move down', keys: 'Alt+ArrowDown' },
    ],
  },
  {
    where: 'On an icon in a sidebar’s row.',
    keys: [
      { label: 'Move icon left', keys: 'Alt+ArrowLeft' },
      { label: 'Move icon right', keys: 'Alt+ArrowRight' },
    ],
  },
]

/** A conflict, said as a question the button answers: "Ctrl+Shift+O is used by New space. Use it here instead?" */
export const takenBy = (keys: Binding, names: string[]) => `${formatBinding(keys)} is used by ${names.join(' and ')}. Use it here instead?`

type Pending = { id: string; keys: Binding; problem: string; conflict?: string[] }

/** Settings → Shortcuts: every action with its keys. Click a row's keys and press new ones to change them. */
export function ShortcutsPage() {
  const keys = useBindings()
  const [recording, setRecording] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const desktop = !!window.kothar
  const shown = shortcutActions().filter((a) => availableHere(a, desktop))
  const anyCustom = shown.some((a) => isCustom(a.id))
  const listRef = useEscCancels<HTMLDivElement>(() => setRecording(null), { active: recording !== null })

  const record = (id: string) => (e: KeyboardEvent) => {
    // Every key goes to the recorder, so nothing else (a shortcut, the dialog) acts on it.
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return setRecording(null)
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      setBinding(id, null)
      setPending(null)
      return setRecording(null)
    }
    const pressed = bindingOf(e.nativeEvent)
    if (!pressed) return
    const refused = refusal(pressed)
    if (refused) return setPending({ id, keys: pressed, problem: refused })
    const others = conflictsOf(id, pressed, keys)
    setRecording(null)
    if (others.length) {
      return setPending({ id, keys: pressed, problem: takenBy(pressed, others.map((o) => o.label)), conflict: others.map((o) => o.id) })
    }
    setPending(null)
    setBinding(id, pressed)
  }

  return (
    <>
      <p className="pb-8 text-sm text-muted">
        While you type in a field with text in it, keys with an arrow, Home, End, Backspace or Delete edit the text instead.
      </p>
      <div ref={listRef} className={GROUP}>
        {shown.map((action) => {
          const isRecording = recording === action.id
          const problem = pending?.id === action.id ? pending : undefined
          return (
            <div
              key={action.id}
              id={settingAnchor('shortcut', action.id)}
              className="flex scroll-mt-12 flex-col gap-6 rounded-sm py-12 transition-[background-color,box-shadow] not-first:border-t"
              data-action={action.id}
            >
              <div className="flex items-center gap-12">
                <span className="min-w-0 flex-1">{action.label}</span>
                <button
                  type="button"
                  aria-label={`Keys for ${action.label}`}
                  aria-pressed={isRecording}
                  className={`flex h-26 min-w-90 items-center justify-center rounded border px-8 transition-colors ${isRecording ? 'border-accent bg-bg text-accent' : 'bg-raised hover:bg-hover'}`}
                  onClick={() => {
                    setPending(null)
                    setRecording(isRecording ? null : action.id)
                  }}
                  onKeyDownCapture={isRecording ? record(action.id) : undefined}
                  onBlur={() => isRecording && setRecording(null)}
                >
                  {isRecording ? <span className="text-sm">Press keys…</span> : <Keys binding={keys[action.id] ?? null} />}
                </button>
                <Button
                  variant="ghost"
                  size="small"
                  className={isCustom(action.id) ? '' : 'invisible'}
                  aria-label={`Reset ${action.label}`}
                  onClick={() => {
                    setPending(null)
                    const was = keys[action.id] ?? null
                    resetBinding(action.id)
                    showToast({
                      message: `${action.label}: back to ${action.defaultKeys ? formatBinding(action.defaultKeys) : 'no keys'}`,
                      action: { label: 'Undo', run: () => setBinding(action.id, was) },
                    })
                  }}
                >
                  Reset
                </Button>
              </div>
              {problem && (
                <div className="flex items-center justify-end gap-8 text-sm text-amber" role="status">
                  <span>{problem.conflict ? problem.problem : `${formatBinding(problem.keys)}: ${problem.problem}`}</span>
                  {problem.conflict && (
                    <Button
                      size="small"
                      onClick={() => {
                        for (const other of problem.conflict!) setBinding(other, null)
                        setBinding(problem.id, problem.keys)
                        setPending(null)
                      }}
                    >
                      Use it here
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div id={settingAnchor('shortcuts', 'reset')} className="flex scroll-mt-12 justify-end rounded-sm pt-12 transition-[background-color,box-shadow]">
        <Button
          disabled={!anyCustom}
          onClick={async () => {
            setPending(null)
            const count = shortcutActions().filter((a) => isCustom(a.id)).length
            const ok = await confirm({
              text: `Reset ${count} ${count === 1 ? 'shortcut' : 'shortcuts'}?`,
              body: 'Every action goes back to its default keys.',
              ok: 'Reset all',
              danger: true,
            })
            if (ok) resetAllBindings()
          }}
        >
          Reset all
        </Button>
      </div>
      {FIXED_KEYS.map(({ where, keys }) => (
        <div key={where} data-fixed-keys>
          <p className="pt-16 pb-8 text-sm text-muted">{where} These keys can't be changed.</p>
          <div className={GROUP}>
            {keys.map(({ label, keys }) => (
              <div key={label} className="flex items-center gap-12 py-12 not-first:border-t">
                <span className="min-w-0 flex-1">{label}</span>
                <span className="flex h-26 min-w-90 items-center justify-center px-8">
                  <Keys binding={keys} />
                </span>
                <span className="invisible" aria-hidden="true">
                  <Button variant="ghost" size="small" tabIndex={-1}>
                    Reset
                  </Button>
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </>
  )
}
