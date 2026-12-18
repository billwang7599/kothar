// How a selectable row looks, everywhere a list picks one thing (the sidebar's chats, extension lists, the Memory tab's
// list). The open row is raised (the --raised fill, lifted by the raised elevation's contact line) with the accent down
// its left edge; a hovered row gets only a flat, lighter wash, so the open row never looks like the one under the
// pointer, even in the light theme where --raised is only a few shades off the panel. Keyboard focus keeps the app's
// own accent outline (styles.css).

/** The open row, for rows that pick it by class. */
export const ROW_SELECTED = 'bg-raised text-text shadow-[inset_2px_0_0_var(--accent),var(--shadow-raised)]'
/** A row under the pointer (or with its menu open), for rows that pick the open one by class. */
export const ROW_HOVER = 'hover:bg-raised/50 has-data-[state=open]:bg-raised/50 has-data-[state=open]:text-text'
/**
 * A row in a list with a HoverGlide (hover-glide.tsx): no hover wash of its own, since the list's one wash glides
 * under it, but still lit while its menu is open.
 */
export const ROW_GLIDE = 'has-data-[state=open]:bg-raised/50 has-data-[state=open]:text-text'
/**
 * The same two states for a row button marked open with aria-pressed: the wash only on rows that aren't open, so
 * hovering the open row leaves it looking open.
 */
export const ROW_PRESSABLE =
  'hover:not-aria-pressed:bg-raised/50 aria-pressed:bg-raised aria-pressed:text-text aria-pressed:shadow-[inset_2px_0_0_var(--accent),var(--shadow-raised)]'
