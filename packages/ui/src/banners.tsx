import type { HTMLAttributes, ReactNode, Ref } from 'react'
import type { Account, EngineInfo } from '@kothar/core/shared'
import { AnimatePresence, m } from 'motion/react'
import { Button } from './controls.tsx'
import { accountName } from './accounts.ts'
import { ENGINE_STATUS } from './engine-state.tsx'
import { engineName } from './state.ts'

// One notice, two shapes: a Banner across the top of a pane, and a Callout boxed in with what it's about. Each tone has
// one fill, one edge and one dot colour, so "Update available" at the top and "Restart to apply" in Settings read as the
// same kind of thing, and amber is the same strength everywhere (--color-warning-bg, the needs-you amber at 12%).
// info: news, no action needed (accent). warning: needs you (amber). error: something failed (red).
export const NOTICE_TONES = {
  info: { fill: 'bg-panel', edge: 'border-accent/30', text: 'text-accent' },
  warning: { fill: 'bg-warning-bg', edge: 'border-amber/30', text: 'text-amber' },
  error: { fill: 'bg-error-bg', edge: 'border-red/30', text: 'text-red' },
} as const

export type NoticeTone = keyof typeof NOTICE_TONES

// The tone's dot, drawn before the words in currentColor, so it's never a separate element to keep in step.
const DOT = 'before:size-7 before:shrink-0 before:rounded-full before:bg-current'

type NoticeProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  tone: NoticeTone
  children: ReactNode
  /** Buttons at the end of the line; they wrap under the words when it's narrow. */
  action?: ReactNode
  // Work is stopped until it changes, so screen readers hear it at once (an alert) rather than when idle (a status).
  urgent?: boolean
  /** Off where the words already carry the tone with a shape of their own (a diff problem's severity). */
  dot?: boolean
  ref?: Ref<HTMLDivElement>
  /** Before the words, in the tone's colour: a label such as a diff problem's severity. */
  lead?: ReactNode
}

const words = (children: ReactNode, action: ReactNode, lead: ReactNode) => (
  <>
    {lead}
    <span className="min-w-0 flex-1 wrap-break-word text-text">{children}</span>
    {action && <span className="flex min-w-0 shrink-0 flex-wrap items-center gap-4 text-text">{action}</span>}
  </>
)

// A floating banner is a pill over the pane, not a line in it. Its tone's fill is opaque (mixed into --bg), so the
// transcript never shows through the words.
const FLOATING = 'pointer-events-auto max-w-full rounded-full border shadow-floating'

/** A line across the top of a pane (the chat column, an extension's tab), for something about the whole of it.
 * floating: a pill over the pane instead, for a passing state that mustn't push the work down (`LostConnection`). */
export function Banner({ tone, children, action, lead, urgent, dot = true, floating, className = '', ...rest }: NoticeProps & { floating?: boolean }) {
  const t = NOTICE_TONES[tone]
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      {...rest}
      className={`flex min-h-32 shrink-0 flex-wrap items-center gap-x-8 gap-y-4 py-4 pr-12 pl-16 text-sm ${floating ? `${FLOATING} ${t.edge}` : 'border-b'} ${t.fill} ${t.text} ${dot ? DOT : ''} ${className}`}
    >
      {words(children, action, lead)}
    </div>
  )
}

/** The window lost Kothar: a floating warning just under the chat column's header, over the transcript, so the work
 * doesn't jump down when it comes or up when it goes. It drops 6 px in and fades; with Reduce Motion it only fades
 * (the app's MotionConfig). It sits where the column's header starts, as a zero-height anchor, so banners above it
 * still push the header down and it stays 8 px under the header. */
export function LostConnection({ show }: { show: boolean }) {
  return (
    <div className="relative h-0 shrink-0" data-overlay="lost-connection">
      <div className="pointer-events-none absolute inset-x-0 top-52 z-20 flex justify-center px-12">
        <AnimatePresence initial={false}>
          {show && (
            <m.div key="lost" className="flex min-w-0 max-w-full" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              <Banner tone="warning" urgent floating>
                Lost connection to Kothar. Reconnecting…
              </Banner>
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}

/** The same notice boxed in, inline with what it's about: a page in Settings, the editor, a line of a diff.
 * flush: square and edged only above and below, for a notice that runs the full width of a list (a diff's rows). */
export function Callout({ tone, children, action, lead, urgent, dot = true, flush, className = '', ...rest }: NoticeProps & { flush?: boolean }) {
  const t = NOTICE_TONES[tone]
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      {...rest}
      className={`flex min-w-0 flex-wrap items-center gap-x-8 gap-y-4 text-sm ${flush ? 'border-y px-8 py-4' : 'rounded-lg border py-6 pr-8 pl-12'} ${t.fill} ${t.edge} ${t.text} ${dot ? DOT : ''} ${className}`}
    >
      {words(children, action, lead)}
    </div>
  )
}

/** The open chat's engine can't run: not installed, or not signed in (as its active account). */
export function EngineBanner({ engine, account, openEngines }: { engine: EngineInfo; account?: Account; openEngines: () => void }) {
  const named = engine.installed && account && account.id !== 'default' ? ` as ${accountName(account)}` : ''
  return (
    <Banner
      tone="warning"
      action={
        <Button size="small" onClick={openEngines}>
          Open Engines
        </Button>
      }
    >
      {engineName(engine)} · {ENGINE_STATUS[engine.installed ? 'signedOut' : 'missing'].text}
      {named}.{engine.detail && ` ${engine.detail}`}
    </Banner>
  )
}
