// The usage meter in the chat's top bar, beside what the chat cost: a small ring that always fills for the account's
// current session (meterState). With a percentage it fills to it; with only a status (older versions of Claude Code) it fills
// as a gauge would for that status. It turns red when the session or a weekly limit is getting close or reached; the
// hover then names each limit that did, one short line each ("Weekly, all models: 86% · resets Fri 3:00 pm"), and
// otherwise says the session's use and reset, and when the engine said so once that's a while ago. When the session
// itself is close or reached, when it resets is also said beside the ring, in words. A click opens Settings → Usage,
// which lists every limit. The limits are only the account
// the chat runs on now (header.tsx picks it), so another account's weekly warning never colours it. Nothing shows until
// an engine has said where the account stands. It stays at every width (the cost beside it hides in a narrow window).
// How much of the session is used is never only in the hover: when the engine gives a percentage it's beside the ring,
// short and tabular ("62%"), and it gives way before the reset time and the ring as the header narrows. Never a token
// count (those show only with Show token counts on).
import { m } from 'motion/react'
import type { EngineAccounts } from '@kothar/core/shared'
import { Hint, SPRING } from '../controls.tsx'
import { HEADER_GIVES_WAY } from './header-gives-way.ts'
import { activeAccount, fractionOf, levelOf, meterLine, meterState, percentOf, shortReset, type Level } from '../usage-limits.ts'

const R = 5.25

// With only a status to go on, the ring stands for it as a gauge would: empty while fine, three quarters
// round when close, full once reached. The words beside it and in Settings say which.
const STATUS_FILL: Record<Level, number> = { fine: 0, close: 0.75, reached: 1, reset: 0 }

function Ring({ fraction, level, red }: { fraction: number | undefined; level: Level; red: boolean }) {
  const fill = fraction ?? STATUS_FILL[level]
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" className={`shrink-0 -rotate-90 transition-colors ${red ? 'text-red' : 'text-accent'}`}>
      <circle cx="7" cy="7" r={R} fill="none" stroke="currentColor" strokeWidth="1.75" opacity={0.22} />
      <m.circle
        cx="7"
        cy="7"
        r={R}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        opacity={fill > 0 ? 1 : 0}
        initial={{ pathLength: 0 }}
        animate={{ pathLength: Math.min(1, Math.max(fill, 0.02)) }}
        transition={SPRING.layout}
      />
    </svg>
  )
}

type Props = {
  /** The accounts of the chat's engine. */
  accounts?: EngineAccounts
  open: () => void
  now: Date
}

export function UsageMeter({ accounts, open, now }: Props) {
  const state = meterState(activeAccount(accounts?.accounts, accounts?.active)?.limits, now)
  if (!state) return null
  const { window, red, reasons } = state
  const level = levelOf(window, now)
  // The session's own reset, beside the ring, once it is the one close or reached.
  const reset = level === 'close' || level === 'reached' ? shortReset(window, now) : undefined
  const fraction = fractionOf(window, now)
  const lines = (red ? reasons : [window]).map((w) => meterLine(w, now))
  return (
    <Hint text={lines.map((line) => <span key={line} className="block">{line}</span>)}>
      <button
        type="button"
        aria-label={lines.join('; ')}
        data-usage-meter={red ? 'red' : 'fine'}
        // The app's 2 px accent ring on keyboard focus, as every other control (styles.css :focus-visible).
        className="flex h-26 shrink-0 items-center gap-6 rounded-sm px-6 text-xs transition-[background-color] hover:bg-raised"
        onClick={open}
      >
        <Ring fraction={fraction} level={level} red={red} />
        {fraction !== undefined && (
          <span className={`min-w-[3ch] whitespace-nowrap text-muted tabular-nums ${HEADER_GIVES_WAY.percent}`} data-usage-percent>
            {percentOf(fraction)}
          </span>
        )}
        {reset && <span className={`whitespace-nowrap tabular-nums text-red ${HEADER_GIVES_WAY.reset}`}>{reset}</span>}
      </button>
    </Hint>
  )
}
