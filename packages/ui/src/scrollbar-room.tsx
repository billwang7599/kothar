/**
 * As wide as a scrollbar here: nothing where scrollbars float over the content (most Macs, phones). One on each side of
 * a message box matches the gutters of the scroller above it (the transcript, the Inbox's list), so the box is exactly
 * as wide as what's in it.
 */
export const ScrollbarRoom = () => <div className="h-0 shrink-0" style={{ overflow: 'hidden', scrollbarGutter: 'stable' }} aria-hidden="true" />
