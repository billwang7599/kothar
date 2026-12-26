// Settings → Usage: for each engine that reports usage limits, each of its accounts and where every limit stands: how
// much is used (a bar, where the engine says) or how close it is, and when it resets. Engines say this only while a
// chat runs, so an account shows what was true the last time one ran on it, and a limit the engine last spoke of before
// the others says when that was.
import type { Account, AccountWindow, EngineAccounts, EngineInfo, UsageWindow } from '@kothar/core/shared'
import { agoSentence } from '@kothar/core/shared'
import { GROUP, Meter } from '../controls.tsx'
import { accountName, listedAccounts } from '../accounts.ts'
import { useNow } from '../elapsed.ts'
import { engineName } from '../state.ts'
import { fractionOf, LEVEL_TEXT, LEVEL_TONE, LEVEL_WORDS, levelOf, oldWords, percentOf, resetSentence, sortedWindows, WINDOW_NAMES, type Level } from '../usage-limits.ts'
import { Section } from './rows.tsx'

export const USAGE_PAGE_INTRO = 'How much of each account’s usage limits is used, and when each one resets.'
export const USAGE_EMPTY = 'Usage shows here after a chat runs on this account.'
export const NO_LIMIT_ENGINES = 'None of the engines that are on report usage limits. Claude Code, Codex and Antigravity CLI do.'

/** How much of a window is used, as a bar that fills to it (instantly with Reduce Motion), and its percent. */
export function UsageBar({ fraction, level, label }: { fraction: number; level: Level; label: string }) {
  const percent = percentOf(fraction)
  return (
    <span className="flex items-center gap-8">
      <Meter value={fraction} tone={LEVEL_TONE[level]} label={label} valueText={`${percent} used`} className="w-120" />
      <span className={`w-36 text-right text-sm tabular-nums ${LEVEL_TEXT[level]}`}>{percent}</span>
    </span>
  )
}

function WindowRow({ window, cardAt, now }: { window: AccountWindow; cardAt: string; now: Date }) {
  const level = levelOf(window, now)
  const fraction = fractionOf(window, now)
  const name = window.label ?? windowName(window)
  // Its own time only when it's old and not the card's "Updated …" already.
  const old = window.at && agoSentence(window.at, now) !== agoSentence(cardAt, now) ? oldWords(window, now) : undefined
  const reset = resetSentence(window, now)
  const about = reset && old ? `${reset} · ${old}` : (reset ?? old?.replace(/^u/, 'U'))
  return (
    <div className="flex flex-wrap items-center gap-x-16 gap-y-6 py-12 not-first:border-t" data-usage-window={window.kind}>
      <div className="flex min-w-[min(180px,100%)] flex-1 flex-col gap-2">
        <span>{name}</span>
        {about && <span className="text-sm text-muted">{about}</span>}
      </div>
      {fraction !== undefined ? (
        <UsageBar fraction={fraction} level={level} label={name} />
      ) : (
        <span className={`text-sm ${LEVEL_TEXT[level]}`} data-usage-level={level}>
          {LEVEL_WORDS[level]}
        </span>
      )}
    </div>
  )
}

// A window's name by its kind; the engine's own label wins when it gives one.
const windowName = (window: UsageWindow) => WINDOW_NAMES[window.kind]

function AccountCard({ account, active, showActive, now }: { account: Account; active: boolean; showActive: boolean; now: Date }) {
  const limits = account.limits
  const name = accountName(account)
  return (
    <div className={GROUP} aria-label={`${name} usage`} role="group" data-usage-account={account.id}>
      <div className="flex flex-wrap items-baseline gap-x-8 gap-y-2 py-12">
        <span className="min-w-0 font-medium wrap-break-word">{name}</span>
        {showActive && active && <span className="rounded-full bg-green/14 px-8 py-2 text-xs text-green">Active</span>}
        {limits && <span className="ml-auto text-sm text-faint tabular-nums">Updated {agoSentence(limits.at, now)}</span>}
      </div>
      {limits ? (
        sortedWindows(limits.windows).map((w) => <WindowRow key={`${w.kind} ${w.label ?? ''}`} window={w} cardAt={limits.at} now={now} />)
      ) : (
        <p className="border-t py-12 text-sm text-muted">{USAGE_EMPTY}</p>
      )}
    </div>
  )
}

/**
 * Where the engine's maker lets you spend free limit resets (claude.ai), which Kothar can't see or use: opened in your
 * browser, where you use one yourself.
 */
function ResetsLink({ resets }: { resets: { url: string; name: string } }) {
  return (
    <a className="text-sm text-accent underline" href={resets.url} target="_blank" rel="noreferrer" data-limit-resets>
      Manage limit resets on {new URL(resets.url).host}
    </a>
  )
}

/** One engine's accounts, the one in use first. */
function EngineUsage({ engine, accounts, now }: { engine: EngineInfo; accounts: EngineAccounts; now: Date }) {
  const listed = listedAccounts(accounts)
  const ordered = listed.accounts.toSorted((a, b) => Number(b.id === listed.active) - Number(a.id === listed.active))
  // Said once per engine that has given no percentage yet, so its words (not bars) don't look like something missing.
  const anyFraction = ordered.some((a) => a.limits?.windows.some((w) => w.usedFraction !== undefined))
  const anyLimits = ordered.some((a) => a.limits)
  const name = engineName(engine)
  const resets = engine.limitResets
  const hint = anyLimits && !anyFraction ? `So far ${name} has said whether each limit is fine, close or reached, not how much is used.` : undefined
  return (
    <Section id={`usage-${engine.id}`} title={name} hint={hint} action={resets && <ResetsLink resets={resets} />} plain>
      <div className="flex flex-col gap-12">
        {ordered.map((a) => (
          <AccountCard key={a.id} account={a} active={a.id === listed.active} showActive={ordered.length > 1} now={now} />
        ))}
      </div>
    </Section>
  )
}

export function UsagePage({ engines, accounts, now: given }: { engines: EngineInfo[]; accounts: EngineAccounts[]; now?: Date }) {
  const ticking = useNow()
  const now = given ?? new Date(ticking)
  const shown = engines.flatMap((engine) => {
    const own = accounts.find((a) => a.engine === engine.id)
    // Engines whose sessions report limits, and those that only say when asked with /usage (Antigravity CLI).
    return engine.enabled && (engine.limits || engine.usageCommand) && own ? [{ engine, accounts: own }] : []
  })
  return (
    <div id="section-usage" className="flex scroll-mt-12 flex-col">
      {shown.length ? (
        shown.map(({ engine, accounts }) => <EngineUsage key={engine.id} engine={engine} accounts={accounts} now={now} />)
      ) : (
        <p className="text-sm text-muted">{NO_LIMIT_ENGINES}</p>
      )}
    </div>
  )
}
