// The paths of Kothar's own icons (ICONS), with no React: the app's Icon (panel-icons.tsx) draws them, and the page
// kit (frame/kit.ts) turns them into the .k-icon masks a custom page uses, so an icon is the same in both.
import type { BuiltinIcon } from '@kothar/core/shared'

/** Kothar's icons (ICONS), drawn as 16px outlines on a 16 × 16 grid, 1.4px lines with round ends. */
export const ICON_PATHS: Record<BuiltinIcon, string> = {
  sliders: 'M3 4.5h10M3 8h10M3 11.5h10M6 3v3M10.5 6.5v3M5 10v3',
  book: 'M3 3.5h3.5A1.5 1.5 0 0 1 8 5v8a1.5 1.5 0 0 0-1.5-1.5H3zM13 3.5H9.5A1.5 1.5 0 0 0 8 5v8a1.5 1.5 0 0 1 1.5-1.5H13z',
  pulse: 'M1.5 8.5h3l1.5-4 3 7.5 1.5-3.5h4',
  checklist: 'M2.5 4.5l1.2 1.2 2-2.2M2.5 10l1.2 1.2 2-2.2M8 4.8h5.5M8 10.3h5.5',
  diff: 'M8 2.5v6M5 5.5h6M5 12.5h6',
  layers: 'M8 2.5l5.5 3-5.5 3-5.5-3zM2.5 8.5l5.5 3 5.5-3M2.5 11l5.5 3 5.5-3',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3l3.2 3.2',
  terminal: 'M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5 6.5l2 1.5-2 1.5M8.5 10.5h2.5',
  plug: 'M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5',
  pin: 'M6 2.5h4M6.5 2.5v4L4.5 9h7l-2-2.5v-4M8 9v4.5',
  // A ribbon with a notch, as on a message's Bookmark (message-actions.tsx).
  bookmark: 'M4.5 2.5h7v11L8 10.5l-3.5 3z',
  note: 'M3 3.5h6M3 6.5h6M3 9.5h3.5M11.5 4.5l2 2-5 5h-2v-2z',
  globe:
    'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM2.5 8h11M8 2.5c1.6 1.7 2.3 3.5 2.3 5.5S9.6 11.8 8 13.5M8 2.5C6.4 4.2 5.7 6 5.7 8s.7 3.8 2.3 5.5',
  sparkle: 'M8 2.5l1.3 3.7 3.7 1.3-3.7 1.3L8 12.5l-1.3-3.7L3 7.5l3.7-1.3z',
  bolt: 'M9 2.5L4 9h4l-1 4.5L12 7H8z',
  folder: 'M2.5 4.5a1 1 0 0 1 1-1h2.8l1.5 1.5h4.7a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z',
  file: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3M6 8.5h4M6 11h4',
  chat: 'M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5l-3 2.5V11h-1a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z',
  clock: 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8 5v3.2l2 1.3',
  star: 'M8 2.2l1.7 3.6 3.9.5-2.9 2.7.8 3.9L8 11l-3.5 1.9.8-3.9-2.9-2.7 3.9-.5z',
  gauge: 'M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11.5l2.5-3.5',
  // A root over two children, for a tree.
  tree: 'M8 2a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM4 11a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM12 11a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM8 5v3M4 11V8h8v3',
  // A brain from the front, two lobed halves with a fold at each temple and below, for Memory (Memory Tree).
  brain:
    'M8 4a2 2 0 0 0-3.7-.6A2 2 0 0 0 3 6.3a2.2 2.2 0 0 0 .3 3.6A2.1 2.1 0 0 0 5.6 12.6 1.8 1.8 0 0 0 8 12.5M8 4a2 2 0 0 1 3.7-.6A2 2 0 0 1 13 6.3a2.2 2.2 0 0 1-.3 3.6 2.1 2.1 0 0 1-2.3 2.7A1.8 1.8 0 0 1 8 12.5M8 4v8.5M3.3 9.9c.6-.4 1.4-.5 2-.2M12.7 9.9c-.6-.4-1.4-.5-2-.2M4.3 3.4c.1.6.5 1.1 1.1 1.3M11.7 3.4c-.1.6-.5 1.1-1.1 1.3',
  // A circular arrow, for Refresh (on an extension's button; ExtensionView button.icon).
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3',
  // A tick, for a toggle such as a file's Read mark (a button's pressed).
  check: 'M3.5 8.5l3 3 6-7',
  // Two chevrons meeting, and parting: Collapse all and Expand all.
  collapse: 'M5 3l3 3 3-3M5 13l3-3 3 3',
  expand: 'M5 6l3-3 3 3M5 10l3 3 3-3',
  eye: 'M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z',
  // Three short lines, the grip a row is dragged by (a list's reorder).
  grip: 'M4.5 5.5h7M4.5 8h7M4.5 10.5h7',
  // A pencil on a slant, for Rename (a list's renameable row).
  pencil: 'M10.5 3l2.5 2.5-7 7H3.5V10zM9 4.5l2.5 2.5',
  // Arrows out to two corners, as the popup's own Fill the window: Expand, something shown at full size.
  maximize: 'M10 2.5h3.5V6M6 13.5H2.5V10M13.5 2.5L9 7M2.5 13.5L7 9',
  // An arrow leaving a box: open outside Kothar, such as in the browser.
  external: 'M9.5 2.5h4v4M13.5 2.5L8 8M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3',
}
