// What every Settings page is built from: a row (label left, control right), a titled section, the collapsed Advanced
// part each page keeps its rarely needed settings in, and plain text with its links made clickable.
import { useState, type MouseEvent, type ReactNode } from 'react'
import { Chevron, GROUP } from '../controls.tsx'

type RowProps = {
  /** The anchor search and kothar:settings links jump to. */
  id?: string
  name: ReactNode
  /** The explanation, a muted line under the name (after the description). */
  hint?: ReactNode
  /** One muted line under the name: a value or status, not an explanation. */
  description?: ReactNode
  children?: ReactNode
  below?: ReactNode
}

/** The row's one switch, if its controls hold exactly one, so a click on its name or description toggles it as a label would. */
function toggleSwitch(e: MouseEvent<HTMLElement>) {
  const switches = e.currentTarget.parentElement?.querySelector(':scope > [data-row-controls]')?.querySelectorAll<HTMLButtonElement>('[role="switch"]')
  const toggle = switches?.length === 1 ? switches[0]! : undefined
  if (!toggle || toggle.disabled || (e.target instanceof Element && e.target.closest('a, button, input, select, textarea'))) return
  if (window.getSelection()?.toString()) return
  toggle.click()
}

export function SettingRow({ id, name, hint, description, children, below }: RowProps) {
  return (
    <div id={id} className="flex scroll-mt-12 flex-wrap items-center gap-x-16 gap-y-6 rounded-sm py-10 transition-[background-color,box-shadow] not-first:border-t">
      <div
        className="flex min-w-[min(180px,100%)] flex-1 flex-col gap-2 wrap-anywhere [&:has(+[data-row-controls]_[role=switch]:enabled)]:cursor-pointer"
        onClick={toggleSwitch}
        data-row-name
      >
        {name}
        {description && <div className="text-sm text-muted">{description}</div>}
        {hint && <div className="text-sm text-muted" data-row-hint>{hint}</div>}
      </div>
      {children && (
        <div data-row-controls className="flex max-w-full min-w-0 flex-wrap items-center justify-end gap-6">
          {children}
        </div>
      )}
      {below && <div className="min-w-0 basis-full">{below}</div>}
    </div>
  )
}

type NavRowProps = {
  /** The anchor search and kothar:settings links jump to. */
  id?: string
  /** The id of the button that opens the page, so focus can come back to it. */
  openId?: string
  name: string
  /** One short plain line under the name: what it is. The whole explanation is on its page. */
  summary?: ReactNode
  /** Status under the summary, such as what it still needs: inline, as status is. */
  status?: ReactNode
  /** Opens its page. Without it (no page to open now) the row has no › and a click does nothing. */
  open?: () => void
  /** Beside the name, small and faint, such as a community extension's version and author. */
  meta?: ReactNode
  /** Its switch (and any other control), at the right before the ›. Clicking them never opens the page. */
  children?: ReactNode
  below?: ReactNode
}

const INTERACTIVE = 'a, button, input, select, textarea, label, [role="switch"]'

/**
 * A row that opens a page of its own, as in macOS System Settings: name and one short line, its switch at the right, then
 * a ›. A click anywhere on it but its controls opens the page; only the switch turns it on or off. The name is a button,
 * so Tab reaches it and Enter opens the page; the switch is a stop of its own, Space toggling it.
 */
export function NavRow({ id, openId, name, meta, summary, status, open, children, below }: NavRowProps) {
  const ids = openId ?? id ?? name.replace(/[^a-z0-9-]/gi, '-')
  return (
    <div
      id={id}
      data-nav-row
      className={`relative isolate flex scroll-mt-12 flex-wrap items-center gap-x-12 gap-y-6 rounded-sm py-10 transition-[background-color,box-shadow] not-first:border-t before:pointer-events-none before:absolute before:inset-y-2 before:-inset-x-8 before:-z-10 before:rounded-md before:transition-colors before:content-[''] ${open ? 'cursor-pointer hover:before:bg-hover' : ''}`}
      onClick={(e) => {
        if (!open) return
        if (e.target instanceof Element && e.target.closest(INTERACTIVE)) return
        if (window.getSelection()?.toString()) return
        open()
      }}
    >
      <div className="flex min-w-[min(180px,100%)] flex-1 flex-col gap-2 wrap-anywhere" data-row-name>
        <span className="flex flex-wrap items-baseline gap-x-8">
          {open ? (
            <button
              type="button"
              id={openId}
              className="w-fit cursor-pointer text-left focus-visible:outline-offset-4"
              aria-describedby={summary || status ? `${ids}-about` : undefined}
              onClick={open}
            >
              {name}
            </button>
          ) : (
            <span id={openId}>{name}</span>
          )}
          {meta}
        </span>
        {(summary || status) && (
          <div id={`${ids}-about`} className="flex flex-col gap-2 text-sm text-muted">
            {summary && <span data-row-summary>{summary}</span>}
            {status}
          </div>
        )}
      </div>
      <div data-row-controls className="flex max-w-full min-w-0 flex-wrap items-center justify-end gap-6">
        {children}
        {open && (
          <span aria-hidden className="flex cursor-pointer pl-4" data-row-chevron>
            <Chevron />
          </span>
        )}
      </div>
      {below && <div className="min-w-0 basis-full">{below}</div>}
    </div>
  )
}

type SectionProps = {
  id?: string
  title: ReactNode
  hint?: ReactNode
  /** Controls at the right of the title, such as Reset to defaults. */
  action?: ReactNode
  /** Children drawn as they are, not in a card (lists and editors with their own layout). */
  plain?: boolean
  children: ReactNode
}

/** A titled part of a page; its rows sit in one card. */
export function Section({ id, title, hint, action, plain, children }: SectionProps) {
  return (
    <section id={id} aria-label={!plain && typeof title === 'string' ? title : undefined} className="flex scroll-mt-12 flex-col rounded pt-24 transition-colors first:pt-0">
      <div className="flex min-h-26 flex-wrap items-center gap-8 pb-8">
        {/* A mono kicker, like the website's section labels. */}
        <h3 className="min-w-0 flex-1 label-k text-muted">{title}</h3>
        {action}
      </div>
      {hint && <p className="-mt-2 pb-10 text-sm text-muted" data-section-hint>{hint}</p>}
      {plain ? children : <div className={GROUP}>{children}</div>}
    </section>
  )
}

const advancedKey = (page: string) => `kothar.settings.advanced.${page}`

/**
 * The page's rarely needed settings, folded away. Closed by default; it remembers being opened or closed per page.
 * Search and kothar:settings links open it (revealSetting) without changing what it remembers.
 */
export function Advanced({ page, note, children }: { page: string; note?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(() => localStorage.getItem(advancedKey(page)) === 'true')
  return (
    <details
      className="group mt-24 border-t pt-12"
      data-advanced={page}
      open={open}
      onToggle={(e) => {
        const details = e.currentTarget
        if (details.open === open) return
        setOpen(details.open)
        if ('revealed' in details.dataset) delete details.dataset.revealed
        else localStorage.setItem(advancedKey(page), String(details.open))
      }}
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-6 text-sm text-muted hover:text-text">
        <Chevron />
        Advanced
        {note && <span className="text-faint">{note}</span>}
      </summary>
      <div className="flex flex-col pt-16">{children}</div>
    </details>
  )
}

// An extension's text is plain; its web addresses become links.
export const linked = (text: string) =>
  text.split(/(https:\/\/[^\s)]*[^\s).,;:])/).map((part, i) =>
    i % 2 ? (
      <a key={i} className="text-accent underline" href={part} target="_blank" rel="noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  )
