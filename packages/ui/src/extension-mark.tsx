// An installed extension's small mark beside its name, as in Settings' Installed list: its own icon (its sidebar tab's,
// once Kothar has run it), or else a quiet tile with the first letter of its name. Nothing is ever fetched for it.
import { drawsIcon, Icon, useExtensionIcon } from './panel-icons.tsx'

/** The letter a tile shows: the name's first letter or digit, upper case; '?' for a name with none. */
export const tileLetter = (name: string) => (name.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toLocaleUpperCase()

/**
 * A 16 px mark in the text's colour, so it follows the row's muted, hover and active text like Kothar's own icons: the
 * extension's icon, or a letter tile (a hairline square in the same colour).
 */
export function ExtensionMark({ id, name }: { id: string; name: string }) {
  const icon = useExtensionIcon(id)
  if (drawsIcon(icon)) return <Icon icon={icon} size={16} />
  return (
    <span
      aria-hidden="true"
      data-letter-tile={tileLetter(name)}
      // The letter is drawn, not text, so the row's text (and what it's called) stays just the name.
      className="grid size-16 shrink-0 place-items-center rounded-sm border border-current/40 text-2xs leading-none font-semibold before:content-[attr(data-letter-tile)]"
    />
  )
}
