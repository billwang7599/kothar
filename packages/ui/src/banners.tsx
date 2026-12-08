import type { HTMLAttributes, ReactNode, Ref } from 'react'
import type { Account, EngineInfo } from '@kothar/core/shared'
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

/** A line across the top of a pane (the chat column, an extension's tab), for something about the whole of it. */
export function Banner({ tone, children, action, lead, urgent, dot = true, className = '', ...rest }: NoticeProps) {
  const t = NOTICE_TONES[tone]
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      {...rest}
      className={`flex min-h-32 shrink-0 flex-wrap items-center gap-x-8 gap-y-4 border-b py-4 pr-12 pl-16 text-sm ${t.fill} ${t.text} ${dot ? DOT : ''} ${className}`}
    >
      {words(children, action, lead)}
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
