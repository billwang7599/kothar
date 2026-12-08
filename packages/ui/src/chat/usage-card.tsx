// What /usage said, as a small card in the transcript: one row per limit with its percent, a thin bar and when it
// resets, and the engine's whole text under "Full text" in case a line wasn't read. While it runs, the card says so;
// if it failed, it says why in the engine's own words. Only the user's own /usage makes one (usage-command.ts).
import { useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import type { UsageLimit } from '@kothar/core/shared'
import { CopyButton, MOTION } from '../controls.tsx'
import { Dots } from './parts.tsx'
import { useNow } from '../elapsed.ts'
import type { Item } from '../state.ts'
import { CLOSE_FRACTION, percentOf } from '../usage-limits.ts'
import { resetWords } from './error-words.ts'

type UsageItem = Extract<Item, { kind: 'usage' }>

/** When a limit resets, in words: "Resets tomorrow at 2:40 am"; "Has reset" once past; the engine's words otherwise. */
export function resetLine(limit: UsageLimit, now: Date): string | undefined {
  const at = limit.resetsAt ? new Date(limit.resetsAt) : undefined
  if (at && !Number.isNaN(at.getTime())) return at.getTime() <= now.getTime() ? 'Has reset' : `Resets ${resetWords(at, now)}`
  return limit.resets ? `Resets ${limit.resets}` : undefined
}

function LimitRow({ limit, now }: { limit: UsageLimit; now: Date }) {
  const fraction = limit.usedFraction
  const close = fraction !== undefined && fraction >= CLOSE_FRACTION
  const reset = resetLine(limit, now)
  return (
    <li className="flex min-w-0 flex-col gap-4" data-usage-limit>
      <div className="flex min-w-0 items-baseline gap-12">
        <span className="min-w-0 flex-1 text-sm wrap-break-word">{limit.label}</span>
        {fraction !== undefined && (
          <span className={`shrink-0 text-sm tabular-nums ${close ? 'text-red' : 'text-muted'}`} data-usage-percent>
            {percentOf(fraction)}
          </span>
        )}
      </div>
      {fraction !== undefined && (
        <div className="h-4 overflow-hidden rounded-full bg-raised" aria-hidden>
          <m.div
            className={`h-full origin-left rounded-full ${close ? 'bg-red' : 'bg-accent'}`}
            initial={{ scaleX: 0 }}
            animate={{ scaleX: Math.min(1, Math.max(fraction, 0.015)) }}
            transition={{ type: 'spring', bounce: 0, visualDuration: 0.5 }}
          />
        </div>
      )}
      {reset && <span className="text-xs text-faint">{reset}</span>}
    </li>
  )
}

export function UsageCard({ item }: { item: UsageItem }) {
  const now = new Date(useNow())
  const [full, setFull] = useState(false)
  const limits = item.report?.limits ?? []
  const text = item.report?.text ?? ''
  const who = [item.engineName, item.accountName].filter(Boolean).join(' · ')
  return (
    <section
      className="flex w-full max-w-420 min-w-0 flex-col gap-12 rounded-lg border bg-bg px-14 py-12 shadow-raised"
      aria-label="Usage"
      aria-busy={item.checking ? true : undefined}
      data-usage-card
    >
      <header className="flex min-w-0 items-center gap-8">
        <span className="shrink-0 font-semibold">Usage</span>
        {who && <span className="min-w-0 flex-1 truncate text-sm text-muted">{who}</span>}
        {item.checking && <Dots label="checking" className="ml-auto text-sm text-muted" />}
        {text && <CopyButton label="Copy usage" text={text} className="ml-auto" />}
      </header>
      {item.checking ? (
        <p className="text-sm text-muted">Checking your plan's limits…</p>
      ) : item.error ? (
        <p className="text-sm text-red wrap-break-word" role="status">
          Couldn't check usage: {item.error}
        </p>
      ) : limits.length ? (
        <ul className="flex flex-col gap-12">
          {limits.map((limit) => (
            <LimitRow key={limit.label} limit={limit} now={now} />
          ))}
        </ul>
      ) : (
        <p className="text-sm whitespace-pre-wrap text-muted wrap-break-word">{text || 'No limits to show.'}</p>
      )}
      {limits.length > 0 && text && (
        <div className="flex flex-col gap-6">
          <button
            className="w-fit text-xs text-muted transition-colors hover:text-text"
            aria-expanded={full}
            onClick={() => setFull(!full)}
          >
            {full ? 'Hide full text' : 'Full text'}
          </button>
          <AnimatePresence initial={false}>
            {full && (
              <m.pre
                className="overflow-hidden font-mono text-xs whitespace-pre-wrap text-muted wrap-break-word"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={MOTION}
              >
                {text}
              </m.pre>
            )}
          </AnimatePresence>
        </div>
      )}
    </section>
  )
}
