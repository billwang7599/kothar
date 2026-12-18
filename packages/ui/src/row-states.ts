// How a selectable row looks, everywhere a list picks one thing (the sidebar's chats, extension lists, the Memory tab's
// list). The open row is lifted, as a card is (--elevated with the raised shadow), with the accent down its left edge;
// a hovered row gets only a flat wash, half --raised, so the two go opposite ways from the panel: paper above it for
// the open row, a shade into it for the hovered one. (A full --raised fill was only 4 shades past the hover wash in the
// light theme, and nothing darker keeps --faint at 4.5:1.) Keyboard focus keeps the app's own accent outline
// (styles.css).

/** The open row, for rows that pick it by class. */
export const ROW_SELECTED = 'bg-elevated text-text shadow-[inset_2px_0_0_var(--accent),var(--shadow-raised)]'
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
  'hover:not-aria-pressed:bg-raised/50 aria-pressed:bg-elevated aria-pressed:text-text aria-pressed:shadow-[inset_2px_0_0_var(--accent),var(--shadow-raised)]'
