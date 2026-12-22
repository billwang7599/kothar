import { formatBinding, type Binding } from './shortcuts.ts'

// Keys as menus, rows and palettes show them: in launch code, as half the window shows a shortcut. Settings → Shortcuts,
// which changes them, is settings/shortcuts.tsx, loaded with Settings.

/** Keys shown as small caps, the way menus and the search palette show them. */
export function Keys({ binding, className = '' }: { binding: Binding | null; className?: string }) {
  if (!binding) return <span className={`text-sm text-faint ${className}`}>None</span>
  return <kbd className={`font-sans text-sm tracking-[0.06em] text-muted ${className}`}>{formatBinding(binding)}</kbd>
}
