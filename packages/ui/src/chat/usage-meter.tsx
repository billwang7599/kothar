// The usage meter in the chat's top bar, beside what the chat cost: a small ring for the account's current session, or
// for another limit (weekly, extra usage) once that one is getting close or reached, with that limit's name beside the
// ring (meterWindow). With a percentage (Codex) it fills to it; with only a status (Claude Code) it fills as a gauge
// would for that status. When the limit is close or reached, when it resets is said beside it, in words, not only on
// hover. Hovering says how much is used ("62% used · Current session"). A click opens Settings → Usage, which lists
// every limit. Nothing shows until an engine has said where the account stands. It stays at every width (the cost
// beside it hides in a narrow window); the cost's hover card lists every limit.
import { m } from 'motion/react'
import type { EngineAccounts } from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { HEADER_GIVES_WAY } from './header-gives-way.ts'
import { activeAccount, fractionOf, LEVEL_WORDS, levelOf, meterWindow, METER_NAMES, percentOf, shortReset, WINDOW_NAMES, type Level } from '../usage-limits.ts'

const STROKE: Record<Level, string> = { fine: 'text-accent', close: 'text-amber', reached: 'text-red', reset: 'text-faint' }
const WORD: Record<Level, string> = { fine: 'text-faint', close: 'text-amber', reached: 'text-red', reset: 'text-faint' }
const R = 5.25

// With only a status to go on (Claude Code), the ring stands for it as a gauge would: empty while fine, three quarters
// round when close, full once reached. The words beside it and in Settings say which.
const STATUS_FILL: Record<Level, number> = { fine: 0, close: 0.75, reached: 1, reset: 0 }

function Ring({ fraction, level }: { fraction: number | undefined; level: Level }) {
  const fill = fraction ?? STATUS_FILL[level]
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" className={`shrink-0 -rotate-90 ${STROKE[level]}`}>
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
        transition={{ type: 'spring', bounce: 0, visualDuration: 0.45 }}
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
  const window = meterWindow(activeAccount(accounts?.accounts, accounts?.active)?.limits, now)
  if (!window) return null
  const level = levelOf(window, now)
  const fraction = fractionOf(window, now)
  const name = window.label ?? WINDOW_NAMES[window.kind]
  // With only a status (Claude Code) there's no percent to give: a fine account says so, a close one how close.
  const said = fraction !== undefined ? `${percentOf(fraction)} used` : level === 'close' || level === 'reached' ? LEVEL_WORDS[level] : 'Usage unknown'
  const reset = level === 'close' || level === 'reached' ? shortReset(window, now) : undefined
  // Any limit but the session says which it is, in words beside the ring, since the ring alone reads as the session.
  const named = window.kind === 'short' ? undefined : METER_NAMES[window.kind]
  return (
    <Hint text={`${said} · ${name}`}>
      <button
        type="button"
        aria-label={`${said}, ${name.toLowerCase()}${reset ? `, ${reset.toLowerCase()}` : ''}`}
        data-usage-meter={level}
        className="flex h-26 shrink-0 items-center gap-6 rounded-sm px-6 text-xs transition-[background-color] outline-none hover:bg-raised focus-visible:bg-raised"
        onClick={open}
      >
        <Ring fraction={fraction} level={level} />
        {named && <span className={`whitespace-nowrap ${WORD[level]}`}>{named}</span>}
        {reset && (
          <span className={`whitespace-nowrap tabular-nums ${WORD[level]} ${HEADER_GIVES_WAY.reset}`}>
            {named ? `· ${reset}` : reset}
          </span>
        )}
      </button>
    </Hint>
  )
}
