import { memo, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import type { Account, ClientMessage, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { AnimatePresence, m } from 'motion/react'
import { Button, CopyButton } from './controls.tsx'
import { accountName } from './accounts.ts'
import { Dots } from './chat/parts.tsx'
import { onServer } from './connection.ts'
import { useCoreBusy } from './core-busy.ts'
import { CheckAgainButton, ENGINE_STATUS, useCheckAgain } from './engine-state.tsx'
import { useUnsaved } from './unsaved-store.ts'
import { needsSignIn, SIGN_IN_ON_COMPUTER, SignInAgain, signsInElsewhere } from './sign-in-again.tsx'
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

// The words start from 12rem, so a narrow notice wraps its action under them instead of squeezing them into a column a
// word or two wide (or mid-word); the action never gets wider than the line, so a long one (the dev server's "can't
// restart itself") wraps its own words.
const words = (children: ReactNode, action: ReactNode, lead: ReactNode) => (
  <>
    {lead}
    <span className="min-w-0 flex-[1_1_12rem] wrap-break-word text-text" data-notice-words>
      {children}
    </span>
    {action && <span className="flex max-w-full min-w-0 shrink-0 flex-wrap items-center gap-4 text-text">{action}</span>}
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

/**
 * Whether the window has lost Kothar: it had the core's first snapshot (loaded) and the socket has closed since. Before
 * that first answer the window is still connecting, which the workspace says in its own place ("Connecting to the
 * core…"), so each launch or reload doesn't flash an urgent "Lost connection" alert.
 */
export const lostConnection = (state: { connected: boolean; loaded: boolean; rejected?: boolean }, quitting = false) =>
  state.loaded && !state.connected && !state.rejected && !quitting

/** The window lost Kothar: a floating warning just under the chat column's header, over the transcript, so the work
 * doesn't jump down when it comes or up when it goes. It drops 6 px in and fades; with Reduce Motion it only fades
 * (the app's MotionConfig). It's in the chat's own pane, so it's centred over the chat whatever is beside it, and moves
 * with the pane as a sidebar opens, closes or is dragged. It sits where the pane's header starts, as a zero-height
 * anchor, 8 px under the header. While it shows, the transcript beside it fades out under it (`data-shown`, styles.css),
 * so no message's words sit under the pill. Still connected to a core that has stopped
 * answering (core-busy.ts), the same place says so quietly until it answers. While chats can't be saved it says that,
 * until they are (unsaved-store.ts): that can last and take a few lines, so the transcript isn't faded for it, as a mask
 * costs every frame it's on. Memoized: a streamed word skips it. */
export const LostConnection = memo(function LostConnection({ show }: { show: boolean }) {
  const busy = useCoreBusy() && !show
  const unsaved = useUnsaved()
  return (
    <div className="relative h-0 shrink-0" data-overlay="lost-connection" data-shown={show || busy || undefined}>
      <div className="pointer-events-none absolute inset-x-0 top-52 z-20 flex justify-center px-12">
        <AnimatePresence initial={false}>
          {show && (
            <m.div key="lost" className="flex min-w-0 max-w-full" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              <Banner tone="warning" urgent floating>
                Lost connection to Kothar. Reconnecting…
              </Banner>
            </m.div>
          )}
          {busy && (
            <m.div key="busy" className="flex min-w-0 max-w-full" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              <Banner tone="info" dot={false} lead={<Dots label="Waiting" className="text-accent" />} floating className="flex-nowrap!" data-core-busy>
                {onServer() ? 'The server isn’t answering…' : 'Kothar is busy…'}
              </Banner>
            </m.div>
          )}
          {unsaved && !show && !busy && (
            <m.div key="unsaved" className="flex min-w-0 max-w-full" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
              <Banner tone="warning" urgent floating className="rounded-xl!" data-unsaved>
                {unsaved}
              </Banner>
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
})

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

type EngineBannerProps = {
  engine: EngineInfo
  /** The engine's accounts, so a signed-out login can sign in right here. */
  accounts?: EngineAccounts
  account?: Account
  connected?: boolean
  send?: (m: ClientMessage) => void
  openEngines: () => void
  /** The chat's failed message offers the sign-in, so the banner doesn't too. */
  signInBelow?: boolean
}

/** A detail that's only a version ("2.1.0 (Claude Code)", "codex-cli 0.9.1"): nothing to act on. */
const VERSION = /^(?:[\w-]+ )?v?\d+(?:\.\d+)+\S*(?: \([^)]*\))?$/

/**
 * The open chat's engine can't run: not installed, or not signed in (as its active account). It offers the next step
 * in place: Sign in… runs the engine's own sign-in here (its progress in the banner, as on the Accounts page), and a
 * missing engine shows its install command to copy. Only where neither can happen here (an API-key-only engine, an
 * ACP agent's command) does it fall back to Open Engines. Check again re-detects the engines on this computer, for a
 * sign-in or install done in a terminal. Nothing runs or installs by itself.
 */
export function EngineBanner({ engine, accounts, account, connected = true, send, openEngines, signInBelow }: EngineBannerProps) {
  const named = engine.installed && account && account.id !== 'default' ? ` as ${accountName(account)}` : ''
  const signIn = engine.installed && send && needsSignIn(accounts, account) ? account : undefined
  // Where it can't be done from here, the sentence says where, so it doesn't read as a second button by Check again.
  const elsewhere = !!signIn && signsInElsewhere(accounts, signIn)
  const install = !engine.installed ? engine.install : undefined
  return (
    <Banner
      tone="warning"
      data-engine-banner
      action={
        <>
          {signIn && accounts && send ? (
            !signInBelow && !elsewhere && <SignInAgain accounts={accounts} account={signIn} connected={connected} send={send} label="Sign in…" />
          ) : install ? (
            <span className="flex min-w-0 items-center gap-2 rounded border bg-bg py-1 pr-1 pl-8" data-install-command>
              <code className="min-w-0 truncate font-mono text-xs" title={install}>
                {install}
              </code>
              <CopyButton text={install} label={`Copy the command that installs ${engineName(engine)}`} className="opacity-100!" />
            </span>
          ) : (
            <Button size="small" onClick={openEngines}>
              Open Engines
            </Button>
          )}
          {send && <EngineCheckAgain engines={[engine]} send={send} connected={connected} />}
        </>
      }
    >
      {engineName(engine)} · {ENGINE_STATUS[engine.installed ? 'signedOut' : 'missing'].text}
      {named}.{engine.detail && !VERSION.test(engine.detail) && ` ${engine.detail}`}
      {elsewhere && !signInBelow && ` ${SIGN_IN_ON_COMPUTER}.`}
      {install && ' Run this in a terminal, then Check again.'}
    </Banner>
  )
}

function EngineCheckAgain({ engines, send, connected }: { engines: EngineInfo[]; send: (m: ClientMessage) => void; connected: boolean }) {
  const check = useCheckAgain(engines, send)
  return <CheckAgainButton check={check} connected={connected} quiet />
}

/**
 * The full-width banners above the chat column: one at a time, most urgent first. Pass them in urgency order; each
 * renders itself or nothing, and only the first that renders shows (styles.css hides the rest), so the next one comes
 * once the one above is dealt with. A wrapper with no box of its own, so the banners stay lines of the column.
 */
export function TopBanners({ children }: { children: ReactNode }) {
  return (
    <div className="contents" data-top-banners>
      {children}
    </div>
  )
}
