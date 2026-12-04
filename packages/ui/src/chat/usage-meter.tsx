// The composer's usage meter, just before the model chip: a small ring for the limit that holds the chat's account
// back first (bindingWindow). With a percentage (Codex) it fills to it; with only a status (Claude Code) it's a ring of
// the status's colour. When the limit is close or reached, when it resets is said beside it, in words, not only on
// hover. A click opens Settings → Usage. Nothing shows until an engine has said where the account stands.
import { m } from 'motion/react'
import type { EngineAccounts } from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { activeAccount, bindingWindow, fractionOf, LEVEL_WORDS, levelOf, percentOf, shortReset, WINDOW_NAMES, type Level } from '../usage-limits.ts'

const STROKE: Record<Level, string> = { fine: 'text-accent', close: 'text-amber', reached: 'text-red', reset: 'text-faint' }
const WORD: Record<Level, string> = { fine: 'text-faint', close: 'text-amber', reached: 'text-red', reset: 'text-faint' }
const R = 5.25

function Ring({ fraction, level }: { fraction: number | undefined; level: Level }) {
  // Only a status to go on: the whole ring in its colour, quiet while fine.
  const fill = fraction ?? 1
  const quiet = fraction === undefined && level === 'fine'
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
        opacity={quiet ? 0.55 : 1}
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
  now?: Date
}

export function UsageMeter({ accounts, open, now = new Date() }: Props) {
  const window = bindingWindow(activeAccount(accounts?.accounts, accounts?.active)?.limits, now)
  if (!window) return null
  const level = levelOf(window, now)
  const fraction = fractionOf(window, now)
  const name = window.label ?? WINDOW_NAMES[window.kind]
  const said = fraction !== undefined ? `${percentOf(fraction)} used` : LEVEL_WORDS[level].toLowerCase()
  const reset = level === 'close' || level === 'reached' ? shortReset(window, now) : undefined
  return (
    <Hint text={`${name}: ${said}`}>
      <button
        type="button"
        aria-label={`Usage, ${name.toLowerCase()} ${said}${reset ? `, ${reset.toLowerCase()}` : ''}`}
        data-usage-meter={level}
        className="flex h-26 shrink-0 items-center gap-6 rounded-sm px-6 text-sm transition-[background-color] hover:bg-raised"
        onClick={open}
      >
        <Ring fraction={fraction} level={level} />
        {reset && <span className={`whitespace-nowrap tabular-nums ${WORD[level]}`}>{reset}</span>}
      </button>
    </Hint>
  )
}
