// Usage in the chat's header: a quiet total of what its engines reported (cost where the engine says it, and tokens
// only with Settings → Appearance → Show token counts on), for a space with its subagents' added in, and the breakdown
// on hover.
import type { AccountLimits, UsageTotals } from '@kothar/core/shared'
import { HEADER_GIVES_WAY } from './chat/header-gives-way.ts'
import { Hint } from './controls.tsx'
import { useTokenCountsShown } from './token-counts.ts'
import type { ChatView } from './state.ts'
import { fractionOf, LEVEL_WORDS, levelOf, oldWords, percentOf, shortReset, sortedWindows, WINDOW_NAMES } from './usage-limits.ts'

const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'costUsd', 'turns', 'calls', 'unpriced'] as const

const sumUsage = (all: readonly (UsageTotals | undefined)[]): UsageTotals | undefined => {
  const present = all.filter((totals): totals is UsageTotals => totals !== undefined)
  if (!present.length) return undefined
  const sum = Object.fromEntries(FIELDS.map((field) => [field, 0])) as UsageTotals
  for (const totals of present) for (const field of FIELDS) sum[field] += totals[field] ?? 0
  return sum
}

/** A token count as people read it: 950, 12.4k, 3.1M. */
export function formatTokens(tokens: number) {
  if (tokens < 1000) return String(Math.round(tokens))
  const [value, unit] = tokens < 1_000_000 ? [tokens / 1000, 'k'] : [tokens / 1_000_000, 'M']
  return `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)}${unit}`
}

/** Dollars, to the cent from 10 cents on, and to two significant figures below: $0.0042, $0.37, $12.80. */
export function formatCost(usd: number) {
  if (usd <= 0) return '$0'
  if (usd >= 0.1) return `$${usd.toFixed(2)}`
  return `$${Number(usd.toPrecision(2))}`
}

export const tokensIn = (u: UsageTotals) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens

// The chip's text: the cost when engines reported one, else the tokens; none when there's no cost and token counts are
// hidden (Show token counts off), so no count ever shows unless the user asked for counts.
export function usageLabel(u: UsageTotals, tokens = true) {
  if (u.costUsd > 0) return formatCost(u.costUsd)
  return tokens ? `${formatTokens(tokensIn(u))} tokens` : undefined
}

/** What the header shows for a chat: a space with every chat below it, any other chat (a worker, Home) its own. */
export function usageFor(chats: readonly ChatView[], chat: ChatView) {
  const own = chat.usage
  if (chat.parentId !== undefined || chat.extension) {
    const total = sumUsage([own, chat.workersUsage])
    return total && { total, own }
  }
  const below = new Map<string, ChatView[]>()
  for (const c of chats) if (c.parentId !== undefined) below.set(c.parentId, [...(below.get(c.parentId) ?? []), c])
  const workers: ChatView[] = []
  const walk = (id: string) => {
    for (const child of below.get(id) ?? []) {
      workers.push(child)
      walk(child.id)
    }
  }
  walk(chat.id)
  const fromWorkers = sumUsage([chat.workersUsage, ...workers.flatMap((w) => [w.usage, w.workersUsage])])
  const total = sumUsage([own, fromWorkers])
  return total && { total, own, workers: fromWorkers }
}

function Row({ label, usage, tokens }: { label: string; usage?: UsageTotals; tokens: boolean }) {
  const text = usage && usageLabel(usage, tokens)
  if (!text) return null
  return (
    <div className="flex justify-between gap-16">
      <span>{label}</span>
      <span className="tabular-nums">{text}</span>
    </div>
  )
}

function Breakdown({ total, own, workers, tokens }: NonNullable<ReturnType<typeof usageFor>> & { tokens: boolean }) {
  const parts = [
    ['Input', total.inputTokens],
    ['Output', total.outputTokens],
    ['Cache reads', total.cacheReadTokens],
    ['Cache writes', total.cacheWriteTokens],
  ] as const
  const counted = [
    total.turns && `${total.turns} ${total.turns === 1 ? 'turn' : 'turns'}`,
    total.calls && `${total.calls} background ${total.calls === 1 ? 'call' : 'calls'}`,
  ].filter(Boolean)
  return (
    <div className="flex min-w-200 flex-col gap-4">
      <div className="font-semibold">Usage engines reported</div>
      {workers && (
        <>
          <Row label="This chat" usage={own} tokens={tokens} />
          <Row label="Subagents" usage={workers} tokens={tokens} />
        </>
      )}
      {parts
        .filter(([, n]) => tokens && n > 0)
        .map(([label, n]) => (
          <div key={label} className="flex justify-between gap-16 text-muted">
            <span>{label}</span>
            <span className="tabular-nums">{formatTokens(n)} tokens</span>
          </div>
        ))}
      {total.costUsd > 0 && (
        <div className="flex justify-between gap-16">
          <span>Cost</span>
          <span className="tabular-nums">{formatCost(total.costUsd)}</span>
        </div>
      )}
      {counted.length > 0 && <div className="text-faint">{counted.join(', ')}</div>}
      <div className="text-faint">
        {total.costUsd > 0
          ? 'The cost is what the engine reports at API prices; a subscription is billed its own way.'
          : 'The engine reports no cost.'}
        {total.unpriced > 0 && total.costUsd > 0 && ` ${total.unpriced} without a cost (Codex reports none) aren’t in it.`}
      </div>
    </div>
  )
}

/**
 * Each of the account's limits that still holds, as one short line: "Weekly, all models: getting close · resets Fri 3:00
 * pm". None once every one has reset or before an engine has said.
 */
export function limitLines(limits: AccountLimits | undefined, now: Date) {
  return sortedWindows(limits?.windows ?? []).flatMap((window) => {
    const level = levelOf(window, now)
    if (level === 'reset') return []
    const fraction = fractionOf(window, now)
    const said = fraction !== undefined ? `${percentOf(fraction)} used` : LEVEL_WORDS[level].toLowerCase()
    const reset = shortReset(window, now)
    const old = oldWords(window, now)
    return [`${window.label ?? WINDOW_NAMES[window.kind]}: ${said}${reset ? ` · ${reset.replace(/^Resets/, 'resets')}` : ''}${old ? ` · ${old}` : ''}`]
  })
}

function Limits({ lines }: { lines: string[] }) {
  return (
    <div className="flex flex-col gap-4" data-usage-limits>
      <div className="font-semibold">Usage limits</div>
      {lines.map((line) => (
        <div key={line} className="text-muted">
          {line}
        </div>
      ))}
      <div className="text-faint">For the whole account, not just this chat.</div>
    </div>
  )
}

/**
 * The header's usage chip, or nothing while no usage is reported, or while only tokens are and token counts are hidden;
 * its card also lists the account's usage limits.
 */
export function UsageTotal(props: { usage?: ReturnType<typeof usageFor>; limits?: AccountLimits; now?: Date }) {
  const { usage, limits, now } = props
  const tokens = useTokenCountsShown()
  const label = usage && tokensIn(usage.total) + usage.total.costUsd > 0 ? usageLabel(usage.total, tokens) : undefined
  if (!usage || !label) return null
  const lines = now ? limitLines(limits, now) : []
  return (
    <Hint
      text={
        <div className="flex flex-col gap-12">
          <Breakdown {...usage} tokens={tokens} />
          {lines.length > 0 && <Limits lines={lines} />}
        </div>
      }
      side="bottom"
      align="end"
    >
      <span
        tabIndex={0}
        aria-label={`Usage: ${label}`}
        // The usual focus outline (styles.css :focus-visible), and a soft hover: its numbers are one hover or Tab away.
        className={`shrink-0 cursor-default rounded-sm text-xs text-faint tabular-nums transition-colors duration-(--fast) hover:text-muted focus-visible:text-muted ${HEADER_GIVES_WAY.cost}`}
      >
        {label}
      </span>
    </Hint>
  )
}
