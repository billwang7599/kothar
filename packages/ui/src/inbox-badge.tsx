/** The Inbox's count on the button that shows the left sidebar, while that sidebar and its Inbox badge are hidden. */
export function InboxCountBadge({ waiting }: { waiting: number }) {
  if (!waiting) return null
  return (
    <span
      aria-hidden="true"
      data-inbox-count
      className="pointer-events-none absolute -top-2 -right-4 min-w-14 rounded-full bg-amber px-3 text-center text-[10px] leading-[14px] font-semibold text-bg tabular-nums"
    >
      {waiting > 99 ? '99+' : waiting}
    </span>
  )
}
