// The running turn's status row at the foot of the transcript: "Working… 12s", ticking in place.
import type { ChatView } from '../state.ts'
import { LiveTime } from '../live-time.tsx'
import { Chevron, Hint } from '../controls.tsx'
import { Text } from '../text-row.tsx'

/** How long the turn has run: `12s` under a minute, then `1:05`, then `1:02:05`, as a clock reads. */
export function workingTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const two = (n: number) => String(n).padStart(2, '0')
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}:${two(s % 60)}`
  return `${Math.floor(m / 60)}:${two(m % 60)}:${two(s % 60)}`
}

/**
 * When this window first saw a turn whose start isn't in its loaded log (a chat opened mid-turn on a later page, or a
 * view built from items alone), by chat and the turn's input, so the time doesn't start over on every render.
 */
const seen = new Map<string, number>()
const SEEN_KEPT = 100

/**
 * When the running turn started, in ms: the message (or report) that started it, as the user counts from sending it,
 * else its `turn.started` entry; the turn is everything after the last entry that ended one.
 */
export function turnSince(chat: ChatView, now = Date.now()): number {
  let start: string | undefined
  const entries = chat.entries ?? []
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (entry.type === 'turn.completed' || entry.type === 'session.ended') break
    if (
      (entry.type === 'user.message' && !entry.midTurn) ||
      (entry.type === 'worker.report' && !entry.quiet) ||
      entry.type === 'turn.started'
    )
      start = entry.at
  }
  const at = start === undefined ? NaN : Date.parse(start)
  if (!Number.isNaN(at)) return at
  const input = chat.items.findLastIndex((i) => i.kind === 'user' || i.kind === 'report')
  const key = `${chat.id}\n${(chat.from ?? 0) + input}`
  let first = seen.get(key)
  if (first === undefined) {
    seen.set(key, (first = now))
    if (seen.size > SEEN_KEPT) seen.delete(seen.keys().next().value!)
  }
  return first
}

/**
 * "Working… 12s" while the turn runs, "Stopping…" while it stops. It stays at the foot of the feed for the whole turn,
 * under the streaming reply and the steps, so nothing comes and goes there as the reply alternates between text and
 * steps. The time ticks on the one shared clock (`LiveTime`), so the transcript never renders again for it, and its
 * figures are tabular, so nothing shifts as they change. With the window cut off from Kothar it keeps its room but
 * shows nothing: nothing it could say is known to be true then.
 *
 * Its height and line are `--working-row` (styles.css): 16 px at the default text size, growing with Settings →
 * Appearance → Font size, so the words never spill out of it. With the feed's 10 px gap above it, that's the room a
 * finished reply's end keeps inside its own box (`--reply-end-room` on `ReplyEnd`), so as the turn ends and the row
 * gives way to that room, nothing above or below moves, at any text size.
 */
export function WorkingRow({ chat, connected }: { chat: ChatView; connected: boolean }) {
  const stopping = chat.status === 'stopping'
  return (
    <div className="flex h-(--working-row) shrink-0 items-center gap-6 text-sm leading-(--working-row) text-faint" data-working={chat.status}>
      {connected && (
        <>
          <span className="shimmer" data-status={chat.status}>
            {stopping ? 'Stopping…' : 'Working…'}
          </span>
          <LiveTime since={turnSince(chat)} words={workingTime} data-working-time />
        </>
      )}
    </div>
  )
}

/** The subagents of an idle chat that still work, whose reports it waits for. */
export const workingBelow = (chat: ChatView, chats: readonly ChatView[]) =>
  chat.status === 'idle' ? chats.filter((c) => c.worker && c.parentId === chat.id && !c.archived && c.status !== 'idle') : []

/**
 * "Waiting for 1 subagent" at an idle chat's foot, where Working… sat: its own turn is over, but the work it handed out
 * isn't, and its reports wake it. Never a shimmer or a time, and nothing to stop: the chat itself isn't running. It sits
 * in the room the finished reply keeps at its end (styles.css [data-waiting-on]), so it comes and goes without moving
 * anything, and that reply's Copy and ⋯ keep to the right meanwhile. Clicking it opens the subagent, or with several the
 * sidebar, which lists them. Cut off from Kothar it says nothing, as the Working… row.
 */
export function WaitingRow({ subagents, open, connected }: { subagents: readonly ChatView[]; open: () => void; connected: boolean }) {
  const n = subagents.length
  return (
    <div className="relative flex h-(--working-row) w-fit shrink-0 items-center text-sm leading-(--working-row) text-muted" data-waiting-on>
      {connected && (
        <Hint text={n === 1 ? subagents[0]!.name : undefined}>
          <button type="button" className="touch-hit flex items-center gap-6 rounded-sm transition-colors hover:text-text" onClick={open}>
            <Text kind="value">{`Waiting for ${n} ${n === 1 ? 'subagent' : 'subagents'}`}</Text>
            <Chevron />
          </button>
        </Hint>
      )}
    </div>
  )
}
