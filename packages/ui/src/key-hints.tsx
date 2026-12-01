// Key hints: a quiet row of the shortcuts a new user should know, shown where they start (an empty chat, Get started).
// Every label comes from the live keymap (shortcuts.ts), so a remapped key shows as remapped and an action without keys
// is left out. Each hint is a button that does what its keys do.
import { Hint } from './controls.tsx'
import { formatBinding, runShortcut, shortcutActions, useBindings } from './shortcuts.ts'

type KeyHint = { id: string; label: string; hint?: string }

/** The app's own actions, most useful first. */
const CORE_HINTS: KeyHint[] = [
  {
    id: 'commandPalette',
    label: 'Commands',
    hint: 'Opens any panel, setting or action, including panels whose icon is hidden, such as Activity',
  },
  { id: 'search', label: 'Search chats' },
  { id: 'newSpace', label: 'New space' },
]
const SHORTCUTS_HINT: KeyHint = { id: 'shortcuts', label: 'All shortcuts', hint: 'Every shortcut, remappable' }
/** Extension panels with keys of their own (Notes, Artifacts, Research…), at most this many. */
const MAX_PANELS = 3
const PANEL_PREFIX = 'extension:'

/** The hints to show for these bindings: core actions, panels with keys, then the full list. Actions without keys are dropped. */
export function keyHints(keys: Record<string, string | null>): (KeyHint & { keys: string })[] {
  const panels: KeyHint[] = shortcutActions()
    .filter((a) => a.id.startsWith(PANEL_PREFIX) && keys[a.id])
    .slice(0, MAX_PANELS)
    .map((a) => ({ id: a.id, label: a.label.replace(/^Open /, '') }))
  return [...CORE_HINTS, ...panels, SHORTCUTS_HINT].flatMap((h) => {
    const binding = keys[h.id]
    return binding ? [{ ...h, keys: formatBinding(binding) }] : []
  })
}

export function KeyHints({ className = '', align = 'center' }: { className?: string; align?: 'center' | 'start' }) {
  const hints = keyHints(useBindings())
  if (!hints.length) return null
  return (
    <ul aria-label="Keyboard shortcuts" className={`flex flex-wrap ${align === 'center' ? 'justify-center' : 'justify-start'} gap-x-12 gap-y-4 text-sm text-faint ${className}`} data-key-hints>
      {hints.map((h) => {
        const button = (
          <button
            type="button"
            className="flex items-baseline gap-4 rounded-sm hover:text-muted focus-visible:text-muted"
            onClick={() => runShortcut(h.id)}
          >
            <kbd className="font-sans tracking-[0.06em] text-muted">{h.keys}</kbd>
            <span>{h.label}</span>
          </button>
        )
        return (
          <li key={h.id} data-key-hint={h.id}>
            {h.hint ? <Hint text={h.hint}>{button}</Hint> : button}
          </li>
        )
      })}
    </ul>
  )
}
