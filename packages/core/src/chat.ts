// A chat as the core keeps it while it runs: what's saved (info, entries) plus its live turn state. The core's
// modules share this type; only the core makes and holds chats.
import type { ExtensionWait, TurnSummary, UsageTotals } from '@kothar/extension-api'
import type { HandBack } from './hand-backs.ts'
import type { ChatEntry, ChatInfo, ChatStatus, QueuedMessage, Session } from './shared.ts'

// returned: answers the window that took it back, once. over: the turn is done with it; landed: it took it in after all.
export type TakenBackSteer = QueuedMessage & { returned: () => void; over: (landed: boolean) => void }

export type Chat = {
  info: ChatInfo
  dir: string
  entries: ChatEntry[]
  status: ChatStatus
  session?: Session
  // Stops what gets a turn ready before its session opens: its checkouts, a subagent's setup script, the wait for
  // extensions (turn.ts send).
  preparing?: AbortController
  unsavedText: string
  stopTimer?: ReturnType<typeof setTimeout>
  pendingRequests: Map<string, 'permission' | 'question'>
  // What extensions wait on the user for while the turn runs (ExtensionHost.wait), by extension id.
  waits: Map<string, ExtensionWait>
  // The turn has ended and extensions hear of it (onSessionEnded, onTurnCompleted): a wait now holds the chat.
  ending?: boolean
  // The turn has ended but its changes line is still being made (a git status in a big folder takes a moment), or
  // then what a subagent changed, for its report: it settles once that's done. Until then messages queue rather than
  // start, and what follows the turn (a subagent's report, queued messages) waits for it, so the line sits under its
  // own reply.
  finishing?: Promise<void>
  // An extension's wait holds the chat after its turn ended: it shows waiting, a worker hasn't reported and queued
  // messages wait, until the wait ends. error is the turn's, for the report.
  held?: { error?: string }
  // A worker whose turn ended while subagents it started were still there: it stays, idle, until they've all reported
  // (each report wakes it for a turn of its own, whose reply goes to its lead) and then goes (turn.ts finishWith).
  awaitingChildren?: boolean
  // A worker from before Kothar's last start that hasn't run since: cut off, its lead told, kept so it can be carried
  // on. Stop clears it (turn.ts interrupt).
  cutOff?: boolean
  // Stop was asked for this chat's turn (the user, its lead's stop_chat, an extension): a worker then takes its
  // subagents down with it as it ends, rather than waiting on them. Not set by Kothar's own stops (a usage limit).
  stopAsked?: boolean
  // The user's own Stop is ending this turn, which its end says (turn.completed's byUser).
  stoppedByUser?: boolean
  mcpToken?: string
  queue: QueuedMessage[]
  // Steers the user took back during the running turn, by id: logged after all if the engine says the turn took one in.
  takenBack?: Map<string, TakenBackSteer>
  // The ids of the latest messages windows sent it since Kothar started (sends.ts).
  sends?: Set<string>
  // What was given back to a window that hasn't said it has it (hand-backs.ts).
  handedBack?: HandBack[]
  turns: number
  // The account, engine and model the running turn started on, and the limit it ran into, if any.
  account?: string
  runEngine?: string
  runModel?: string
  // The id the Inspector knows the running turn's session by (SentTurn.turn), for messages steered into it.
  sentTurn?: string
  limit?: { message: string; resetsAt?: string }
  // The engine wrote, thought or called a tool since the chat's last message; a continuation doesn't reset it.
  produced?: boolean
  // The composer modes the running turn started in (modeKey), on for it until it ends or an extension turns one off;
  // none is added while it runs (turn-queue.ts takesIn).
  modes?: Set<string>
  // True while a turn starts on what the user sent: it's in those messages' modes only, not one picked since for a later
  // message (isLive).
  startingOwn?: boolean
  // Where each message id the running session was shown sits in the log (message id → entry index), as its view was
  // made: forget reads the agent's ids through it, so they still name the same messages after an earlier forget.
  seen?: number[]
  // What the running turn has done so far, for onTurnCompleted.
  turn?: { text: string; tools: TurnSummary['tools'] }
  // The usage its engines reported (usage.jsonl), added up: its own, and its removed workers' (usage.ts); read on first
  // use (core.ts usageOf).
  usage?: { own: UsageTotals; carried: UsageTotals }
  // The run the UI last got for this chat (JSON), so a change in Settings or an engine resends only the chats it moves.
  shownRun?: string
  // The wroteAt windows last got for it, so a message the user sends resends it.
  shownWroteAt?: string
  // Saving failed (a full disk, a permission taken away, a read-only drive): the log entries not yet on disk, oldest
  // first, and whether chat.json is behind. Both are written with the next save or retry that works (chat-saves.ts).
  unwritten?: ChatEntry[]
  infoUnsaved?: boolean
  // queue.json is behind chat.queue (turn-queue.ts setQueue): written with the next save or retry that works, so a
  // message already sent from memory isn't read back from an old file and sent again on the next launch.
  queueUnsaved?: boolean
  // Why this chat couldn't be saved, once the user was told; told again only after a save works and a later one fails.
  saveTold?: string
}
