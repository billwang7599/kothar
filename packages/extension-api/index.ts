// requires: the id of another extension this setting needs, such as 'browser'. While that extension is off (or isn't
// installed), Settings greys the setting out and says why ("Needs the Browser extension"), Kothar refuses to change it,
// and the extension reads its default instead of the saved value (context.values), so a run that had it on carries on
// as if it were off. The saved value comes back when the other extension does.
// description: Settings shows it under the label, so lead with what the setting does, in a sentence or two; links
// (https://…) in it can be clicked. hint: the why behind it, shown on hover over the description, such as what it costs.
// under: the key of a boolean setting this one belongs to. A boolean with under is drawn as a checkbox inside that
// setting's row, shown only while it's on, such as which kinds of thing a switched-on feature looks for.
// advanced: drawn in the page's folded More section instead of with the rest, for a setting few people change, such
// as how many background calls run at once.
export type ExtensionSetting = { key: string; label: string; description?: string; hint?: string; requires?: string; under?: string; advanced?: boolean } & (
  | { type: 'select'; options: { value: string | number; label: string }[]; default: string | number }
  // empty: the value an empty box stands for, such as 0 for "use the default" or -1 for "no limit". The box shows
  // empty with the placeholder in grey, and clearing it saves the value. It passes min and max even when outside them.
  // slider: draws a slider with the number beside it instead of a box, snapping to steps (ascending, inside min and
  // max; every whole number from min to max when left out). Uneven steps give the low end finer stops. warn: short
  // inline lines (amber) for values that need the user to know a cost (NumberWarning), shown under the row as the
  // slider moves.
  | {
      type: 'number'
      default: number
      min?: number
      max?: number
      integer?: boolean
      empty?: { value: number; placeholder: string }
      slider?: { steps?: readonly number[] }
      warn?: readonly NumberWarning[]
    }
  | { type: 'boolean'; default: boolean }
  // A blank value means the default. rows: the box's height in lines (4 if left out); 1 draws a one-line field,
  // saved on Enter as well as on leaving it.
  | { type: 'text'; default: string; rows?: number }
)

// One inline warning for a number: shown while the value is from `from` up to `upTo` (both included; either left out
// is open). The first that matches is shown. One short sentence that says what it costs, never a token count.
export type NumberWarning = { from?: number; upTo?: number; text: string }

export type ExtensionValues = Record<string, string | number | boolean>

// The common event stream every engine's adapter speaks. Extensions read it; only adapters write it.

export type ToolKind = 'shell' | 'edit' | 'read' | 'search' | 'fetch' | 'mcp' | 'other'

// What an engine's built-in tool is for, in words every engine shares (Settings → Engines → Tools). Engines' own tool
// names stay inside their adapters; these are what Kothar and extensions talk about.
export type ToolCapability =
  | 'shell'
  | 'edit'
  | 'read'
  | 'search'
  | 'web'
  | 'questions'
  | 'tool-search'
  | 'subagents'
  | 'background-shell'
  | 'skills'
  | 'todos'
  | 'plan-mode'
  | 'scheduling'
  | 'worktrees'
  | 'messaging'
  | 'notifications'
  | 'publishing'

export type Question = {
  header: string
  question: string
  options: { label: string; description: string }[]
  multiSelect: boolean
}

// Keyed by question text: the labels picked, then any text the user typed. Sent without answers, a question is declined.
export type Answers = Record<string, string[]>

// Tokens and cost an engine reported for model calls, in words every engine shares. Any field the engine doesn't report
// is absent (Codex reports no cost; pi's one-shot calls report nothing).
// - inputTokens: input read fresh, without cache reads or writes.
// - outputTokens: what the model wrote, its thinking included.
// - cacheReadTokens, cacheWriteTokens: input read from, and written to, the provider's prompt cache.
// - costUsd: what the engine says the calls cost, in US dollars. An engine on a subscription still reports what the
//   same calls would cost on the API, so read it as a guide, not a bill.
// - model: the engine's own id for the model.
export type Usage = {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  costUsd?: number
  model?: string
}

// One usage-limit window of the account a session runs on, as the engine reports it:
// - kind: short (a few hours, such as 5-hour), weekly, weeklyOpus and weeklySonnet (weekly caps on one model family),
//   weeklyModel (a weekly cap on another model, named by label; one window per label), or spend (a cap on paid extra
//   usage).
// - usedFraction: how much of the window is used, 0 to 1, when the engine says (older versions of Claude Code do not).
// - status: ok, warning (close to the limit) or reached, when the engine says.
// - resetsAt (ISO): when the window starts over.
// - label: the engine's own name for it, when the kind alone doesn't say.
export type UsageWindow = {
  kind: 'short' | 'weekly' | 'weeklyOpus' | 'weeklySonnet' | 'weeklyModel' | 'spend'
  usedFraction?: number
  status?: 'ok' | 'warning' | 'reached'
  resetsAt?: string
  label?: string
}

// One limit as an engine's usage command lists it (Adapter.usage), in the engine's own words:
// - label: its name ("Current session"); usedFraction: 0 to 1, when the line says.
// - resets: when it starts over, as the engine wrote it ("Dec 8 at 2:40am (America/Toronto)"), and resetsAt (ISO) when
//   Kothar could read that.
// - window: the usage-limit window it is, when it's one Kothar tracks (the top bar's meter), so the account's limits
//   can be updated from it.
export type UsageLimit = { label: string; usedFraction?: number; resets?: string; resetsAt?: string; window?: UsageWindow }
// What an engine's usage command said: the limits it could read, and its whole text, kept in case a line wasn't read.
export type LimitsReport = { limits: UsageLimit[]; text: string }

// One run of lines in an edit: each line starts with ' ' (kept), '-' (removed) or '+' (added). oldStart and newStart:
// the first line's number in the file before and after, when the engine says (an edit given only as old and new text
// doesn't know where in the file it is).
export type DiffHunk = { oldStart?: number; newStart?: number; lines: string[] }

// What an edit tool did to one file, as the engine reported it, drawn as the step's diff. change: 'add' for a new file,
// 'delete' for a deleted one. added and removed count every line, omitted ones too. omitted: lines left out of the hunks
// to keep a very large edit small. Built by each adapter from its engine's own report: Kothar never reads the file.
export type EditDiff = { path: string; change?: 'add' | 'delete'; hunks: DiffHunk[]; added: number; removed: number; omitted?: number }

export type EngineEvent =
  | { type: 'turn.started' }
  | { type: 'text.delta'; text: string }
  | { type: 'text.completed'; text: string }
  | { type: 'thinking.delta'; text: string }
  // path: the file an edit or read is about, when the engine names one.
  // diffs: what an edit call changes, when the engine's input says (its old and new text, or a patch).
  | {
      type: 'tool.started'
      toolId: string
      name: string
      kind: ToolKind
      summary: string
      input: unknown
      path?: string
      diffs?: EditDiff[]
    }
  // stopped: the call was cut short and the engine never reported its result (shown as stopped, not done or failed).
  // images: pictures the result carries (a screenshot, a picture the agent read), shown as thumbnails on the row.
  // diffs: what an edit call changed, when the result says more than its start did (such as line numbers); these
  // replace the start's.
  | { type: 'tool.completed'; toolId: string; output: string; isError: boolean; stopped?: boolean; images?: ToolImage[]; diffs?: EditDiff[] }
  | {
      type: 'permission.requested'
      requestId: string
      toolId?: string
      name: string
      kind: ToolKind
      summary: string
      path?: string
      command?: string
      input: unknown
      // The card's own button labels in place of Approve and Deny (Kothar's forget: Forget and Cancel). danger: the yes
      // can't be undone, such as Forget or Discard, so it's red; without it the yes is the card's primary button.
      buttons?: { allow: string; deny: string; danger?: boolean }
    }
  | { type: 'question.asked'; requestId: string; toolId?: string; questions: Question[] }
  // The account ran into a usage or rate limit; resetsAt (ISO) is when it lifts, if the engine says.
  | { type: 'limit.reached'; message: string; resetsAt?: string }
  // Where the account's usage limits stand: the windows the engine just reported on, each replacing the one of its kind
  // seen before. Not kept in the chat's log; the core keeps the latest per account.
  | { type: 'usage.updated'; windows: UsageWindow[] }
  // A message the core passed to Session.steer entered the running turn here, or is handed back unsent.
  | { type: 'steer.landed'; id: string }
  | { type: 'steer.returned'; id: string }
  // The built-in tools the engine says the session has, by its own names (MCP servers' tools left out), as it starts.
  | { type: 'tools.listed'; names: string[] }
  // What the turn's model calls used, sent before turn.completed (or session.ended), once per model the turn called. An
  // engine that doesn't report usage never sends it.
  | { type: 'turn.usage'; usage: Usage }
  // errorKind (here and on session.ended): why it failed, as the engine's adapter reads its error (see TurnErrorKind).
  | { type: 'turn.completed'; error?: string; errorKind?: TurnErrorKind }
  | { type: 'session.ended'; error?: string; errorKind?: TurnErrorKind }

export type PermissionRequest = Extract<EngineEvent, { type: 'permission.requested' }>

export type ChatStatus = 'idle' | 'running' | 'waiting' | 'stopping'

// parentId: set on a subagent (a child chat), to its parent's id. worker: true for a subagent. Fields, types and saved
// names keep the old word "worker" (worker, WorkerCheckoutDetail, workerCheckouts, worker.report, the 'workers' model
// role and ActivityKind 'worker'), so extensions and saved chats keep working; everything the user sees says subagent.
export type ChatSummary = { id: string; name: string; engine: string; parentId?: string; worker?: boolean }

// What an extension can know about any chat. A space is a top-level chat; extension is set on an extension's own chat
// (Home). model: the model its next message runs on, as Kothar picks it (the chat's own pick, its setup's, or its model
// list's), in the engine's own id; absent when nothing can run. runEngine: the engine that model is on, when it isn't
// engine (a busy chat whose list moved, or one whose own pick is on an engine skipped for now, host.skipEngine).
export type ChatDetail = ChatSummary & {
  model?: string
  runEngine?: string
  status: ChatStatus
  // Always false after Kothar 0.6.3, the last that could archive a space.
  archived: boolean
  // The extension whose own chat this is (Home's is 'home'). It says who owns the chat, not what the chat can do:
  // check keepsContext, worker or parentId for that.
  extension?: string
  // Whether the chat keeps context of its own: folders, files and a work folder. True for spaces
  // and their subagents; false for an extension's own chat, such as Home. Check this, not extension, before offering
  // anything that needs a space.
  keepsContext: boolean
  folders: string[]
  files: string[]
  createdAt: string
  // A subagent: how many of its parent's messages there were when it started, so a memory extension can freeze its view
  // of the parent there.
  parentMessages?: number
}

// A git folder in a space's context, checked out in the space's work folder: path and branch of the worktree, and
// the branch the folder was on when Kothar checked it out (absent for checkouts made before Kothar recorded it).
export type Checkout = { folder: string; path: string; branch: string; from?: string }

// A subagent's own checkout of a git folder (Settings → Agents › Subagents → Own worktree per subagent): its worktree and
// branch, and the space's branch it merges into as `from`. worker: the subagent's id (gone once it reported), with its
// name and whether it still runs ('working') or its changes wait for review ('review', or 'kept' by the user).
// countFrom: the commit its own work is counted from, once Kothar has counted it (the subagent may have moved its worktree
// onto a branch above others still waiting for review, which aren't its work); count from `from` without it.
// name: the subagent's short name (the one its task gave it, else its task cut at a word); about: the whole of what it
// was named after, only when name is a cut of it.
// Where its branch lands in the stack: `from` is the space's branch it merges into (its base). head: the branch it
// moved its worktree onto to send for review (a pull request), only when that isn't its own branch; Merge and Squash
// don't apply then, Done does (pr: that pull request's number). under: how many other branches, not yet in `from`, its
// work sits on top of; Merge and Squash are refused then, since they'd bring those in too. All three come from Kothar's
// last count, so they're absent until it has counted.
export type WorkerCheckoutDetail = Checkout & {
  worker: string
  name: string
  about?: string
  state: 'working' | 'review' | 'kept'
  countFrom?: string
  head?: string
  pr?: number
  under?: number
}

// What can be done with a finished subagent's changes (host.reviewSubagent), as the buttons under its report do:
// merge or squash them into the space's branch, keep them for later, discard them (worktree and branch removed), or,
// for work it sent for review on a branch of its own, done (its worktree goes, the branch stays).
export type SubagentReviewAction = 'merge' | 'squash' | 'keep' | 'discard' | 'done'

// What host.reviewSubagent did: ok with the note it left in the space's chat ("Merged … into …"), or not ok with the
// plain-words reason nothing was done, such as the branch also holding other work, a conflict (undone), uncommitted
// changes in the space's checkout, or the subagent still running.
export type SubagentReviewResult = { ok: true; text: string } | { ok: false; reason: string }

// The space a chat belongs to: its work folder (absent until its first message picks one), its folders (git: has a
// .git) and its checkouts, then its subagents' own checkouts. Kothar makes and removes those; an extension's cleanup
// leaves them alone.
export type SpaceDetail = {
  id: string
  name: string
  workDir?: string
  folders: { path: string; git: boolean }[]
  checkouts: Checkout[]
  workerCheckouts?: WorkerCheckoutDetail[]
}

// A picture in a tool's result. An adapter sends it as data (base64); the core saves it in the chat's folder
// (tool-images/) and passes on only its path, so the log, the window and extensions never carry the bytes.
export type ToolImage = { mimeType: string; data?: string; path?: string }

export type Attachment = { name: string; path: string; mimeType: string; size: number }

// A message between two spaces, or from Home to one, carried on a worker.report entry (ChatEntry): reply when it answers one this chat sent.
// allowed: the user said yes to it on a card, as the space it went to was on Allow all.
export type SpaceMessage = { hops: number; reply?: true; allowed?: true }

// One entry of a chat's log, as stored in log.jsonl. Streamed deltas aren't logged; the completed text is.
export type ChatEntry = { at: string } & (
  // midTurn: sent while a turn ran, and taken in by it at this point (steering).
  // from: sent by an extension (ExtensionHost.send), by that extension's id, not typed by the user.
  // modes: the composer modes it was sent with, each "<extension id>\n<toggle id>"; for a midTurn one, those on for the
  // turn it joined.
  // sent: the id the window gave it, so the same message sent again after a dropped connection doesn't run twice.
  // typedAt: when the user sent it, for one that waited in the queue: `at` is when its turn took it in.
  // again: Kothar ran the turn again with this message (ExtensionHost.retry, the user's Try again): a copy of one earlier
  // in the log, which is the one that shows. Also on a worker.report.
  | { type: 'user.message'; text: string; attachments?: Attachment[]; midTurn?: true; from?: string; modes?: string[]; sent?: string; typedAt?: string; again?: true }
  // quiet: a quiet child's report, logged for the user (NewChatSpec.showReport); it didn't start a turn.
  // from: an extension's report (ExtensionHost.report), by that extension's id; chatId is then the extension's id too.
  // changes: a subagent with its own checkouts changed something there, one line per repo; it waits for review.
  // summary: the same in plain words, as the user reads it (its own work only, and where it went).
  // task: a subagent's whole task, when its name is that task cut short (its chat, the only other copy, is gone).
  // space: a message between two spaces, not a subagent's report: chatId and name are the other space's. Without reply,
  // that space's agent sent it (send_message) and this chat's final reply goes back to it; with reply, it's that space's
  // answer to a message this chat sent. hops: how many space-to-space messages led to it, counting this one.
  // upTo: how many entries the subagent's log held when it reported (a restart tells by it, not the clock, whether the
  // subagent has worked since).
  | { type: 'worker.report'; text: string; chatId: string; name: string; task?: string; error?: string; quiet?: true; from?: string; changes?: string[]; summary?: string[]; space?: SpaceMessage; upTo?: number; again?: true }
  // byUser: the user's own Stop ended the turn. A quit, an agent's stop_chat and an extension's end one with the same
  // "Interrupted", without it, as do logs from before Kothar noted it.
  | { type: 'turn.completed'; error: string; errorKind?: TurnErrorKind; byUser: true }
  // outside: Kothar refused an edit of a file in none of the chat's folders.
  | { type: 'permission.resolved'; requestId: string; allow: boolean; auto?: true; outside?: true }
  | { type: 'question.resolved'; requestId: string; answers?: Answers }
  // panel: clicking the note opens that panel of the extension's, then sends it action. card: drawn as a card.
  | {
      type: 'extension.note'
      text: string
      extension?: string
      panel?: string
      action?: ExtensionAction
      card?: ExtensionNoteCard
      // A live card the extension draws (ExtensionNoteView); extension is set with it.
      view?: ExtensionNoteViewRef
      // Shown in place of the error the turn before it ended with (ExtensionNoteOptions.replacesError).
      replacesError?: true
      // Kothar's own note on a subagent's changes: the user merged, squashed or discarded them (into: the branches
      // they went into), so that subagent's report says so.
      reviewed?: { worker: string; action: 'merge' | 'squash' | 'discard'; into?: string[] }
    }
  // The user typed /usage: what the engine's usage command said for the chat's engine and account, or why it couldn't
  // say. It never starts a turn, and memory leaves it out: it's for the user, not the agent. engineName and
  // accountName: what they were called then, for the card.
  // noLimits: the engine reports no usage limits at all ('engine': OpenCode, an ACP agent), or none for this account
  // ('account': an API key); used is then what the chat itself had used by then, as its engines reported it.
  | {
      type: 'usage.report'
      engine: string
      engineName?: string
      account?: string
      accountName?: string
      report?: LimitsReport
      error?: string
      noLimits?: 'engine' | 'account'
      used?: UsageTotals
    }
  // What's left of an entry the user deleted (a message, or a reply with its tool calls and thinking): only when it was
  // logged, so every later entry keeps its index and no index is used twice. Memory and the transcript skip it.
  | { type: 'entry.removed' }
  // What a turn changed (the changes line under its reply): files its edit tools and commands changed, which the core
  // finds itself, and what extensions reported with host.changed, such as a note or a rule. Logged once, as the turn
  // ends. It's for the user: memory and the agents never see it. key names the turn's kept copies of its files
  // (chats/<id>/changes/<key>/), which the line's diffs are drawn from.
  | { type: 'turn.changes'; key: string; items: ChangeItem[] }
  // sshHost: set by the core when the request is a command that reaches one SSH server, and listing that server (with
  // its key) would let it run without asking. The card offers to add it to the space's or Settings' Allowed SSH hosts.
  // alwaysMessage: set by the core on its card before a chat messages a space on Allow all: the space the card offers to
  // let it message without asking.
  | (PermissionRequest & { sshHost?: { host: string; key?: string }; alwaysMessage?: { chatId: string; name: string } })
  // frame: the page an extension showed under the call (ExtensionTool.frame).
  | (Extract<EngineEvent, { type: 'tool.completed' }> & { frame?: ToolFrameRef })
  | Exclude<
      EngineEvent,
      // Usage goes in the chat's usage.jsonl (UsageRecord), not its log; an account's limits in its usage.json.
      { type: 'text.delta' | 'thinking.delta' | 'steer.landed' | 'steer.returned' | 'tools.listed' | 'turn.usage' | 'usage.updated' | 'permission.requested' | 'tool.completed' }
    >
)

// A chat's log as memory reads it: the entries a conversation is made of, numbered from 0 in log order. user is the
// user's words, work a report from a subagent or a message from another chat, talk the agent's reply, tool a tool call,
// echo its output, note a turn that ended early. Every memory (an extension's or the core's own window) numbers the
// same way.
export type MessageKind = 'user' | 'work' | 'talk' | 'tool' | 'echo' | 'note'
export type MemoryMessage = { id: number; kind: MessageKind; at: string; text: string }

// Messages the user deleted from a chat's log, now entry.removed. entries: their indexes in the log, oldest first.
// firstMessage: the first MemoryMessage id that's gone or renumbered: memory numbers only what's left, so every message
// from there on may have a new id, and anything kept by id from there on is out of date. since: when the oldest of them
// was logged; anything kept since then (such as the prompts later turns were sent) may quote them.
export type MessagesRemoved = { chat: ChatDetail; entries: number[]; firstMessage: number; since: string }

// A message the transcript draws on its own: the user's (user), a subagent's report (work) or the agent's reply (talk).
// entry: where it is in the chat's log (host.read's index), which never changes: the log only grows, and an entry the
// user deletes stays as an entry.removed (onMessagesRemoved). text as logged: a report without the line Kothar adds for the agent.
export type ExtensionMessage = { entry: number; kind: 'user' | 'work' | 'talk'; at: string; text: string }

// A small button on each message in the transcript, beside Copy: shown on hover or keyboard focus. A message marked()
// lists keeps the button in view with its icon filled, as a mark (such as a pin), and offers activeLabel instead.
export type ExtensionMessageAction = {
  id: string
  // Such as "Pin", and "Unpin" on a marked message; both default to label.
  label: string
  activeLabel?: string
  // Any icon (ExtensionIconName), drawn filled on a marked message when it's a built-in one.
  icon: ExtensionIconName
  hint?: string
  activeHint?: string
  // The kinds of message it's offered on; all three without it.
  kinds?: ExtensionMessage['kind'][]
  shown?(chat: ChatDetail, context: ExtensionContext): boolean
  // The messages of the chat to mark, by entry. Called when the chat's extensions draw: on opening it, after a run and
  // on host.refresh; keep it quick.
  marked?(chat: ChatDetail, context: ExtensionContext): number[]
  // Then the chat's extensions draw again (marks and open panels), as on host.refresh(chat.id).
  run(message: ExtensionMessage, chat: ChatDetail, context: ExtensionContext): void | Promise<void>
  // An optional name for what run just marked, such as a bookmark's label. When a run leaves the message marked, a
  // small text field opens beside the button, focused, with placeholder's words greyed in it (what shows without a
  // name). Enter with words in it sends them to save, trimmed; Enter with nothing typed, Esc or clicking away closes it
  // and sends nothing, so the mark stands as it is. Run has already saved the mark, so the field never holds it up.
  // label: the field's name for screen readers, such as "Bookmark name".
  naming?: {
    label: string
    placeholder?(message: ExtensionMessage, chat: ChatDetail, context: ExtensionContext): string
    save(message: ExtensionMessage, text: string, chat: ChatDetail, context: ExtensionContext): void | Promise<void>
  }
}

// A folded row under messages in the transcript, such as the Inspector's "What was sent": folded, it shows only its
// label; render draws what's inside when the user unfolds it, so a folded row costs nothing. It's drawn again each
// time it's unfolded, and while it's open, whenever the chat's extensions draw (host.refresh).
export type ExtensionMessageDetail = {
  id: string
  // Short, such as "What was sent"; shown on the folded row.
  label: string
  hint?: string
  // The kinds of message it's offered on; all three without it.
  kinds?: ExtensionMessage['kind'][]
  shown?(chat: ChatDetail, context: ExtensionContext): boolean
  // The messages that get the row, by entry; every message of its kinds without it. Called when the chat's extensions
  // draw, as marked is; keep it quick.
  entries?(chat: ChatDetail, context: ExtensionContext): number[]
  render(message: ExtensionMessage, chat: ChatDetail, context: ExtensionContext): ExtensionView | Promise<ExtensionView>
}

// A mode in a chat's composer, such as "Deep research" or "Plan first": a choice in the message box's + menu (the picker) that
// applies to the next message the user sends. Any extension can add modes, built in or installed, the same way; the
// picker lists them all. Only one mode is picked at a time, across extensions: picking one turns any other off. It's
// one-shot: the message the user sends next takes it, and the picker goes back to no mode. For the turn that message
// starts, host.toggled is true, then off once the turn ends. Sent while a turn runs, it goes into that turn only if the
// turn started in the same mode; otherwise it waits and starts its own. Whatever carries that message on
// (host.continue, host.retry, the user's Try again or Edit, its subagents' reports) is a turn in the same modes, also after a restart, until
// host.setToggle turns the mode off. Modes are told apart by extension id and mode id together, so two extensions may use the same id. What a mode does to its message: `prefix` (text
// put before it), and/or the extension's own hooks reading host.toggled (transformMessage, turnOptions, instructions,
// a tool). The picked mode is saved with the chat until a message takes it (so it outlives a restart), starting at
// `default` (none without it). onChange runs when the user picks or clears it, after the new state is saved. While
// the extension is off, or left out of the chat by its setup, the mode isn't listed, and a picked one waits for it to
// come back, not taken by messages sent meanwhile. (The name composerToggles predates the picker; it stays so
// extensions keep working.)
export type ExtensionComposerToggle = {
  id: string
  // Short, such as "Deep research"; shown in the picker.
  label: string
  // Any icon (ExtensionIconName), such as 'checklist', the Plan tab's, on Plan first.
  icon?: ExtensionIconName
  // Explanations on hover, while it's off and while it's on; both default to label.
  hint?: string
  activeHint?: string
  default?: boolean
  // What `/` in the message box also picks the mode by, such as 'plan' for /plan: listed there while the mode is, and
  // `/plan fix it` sends the rest in the mode. Lowercase letters, digits and dashes. A skill of the same name wins.
  command?: string
  // Put before the message it's sent with, a blank line between, ahead of any extension's transformMessage. The
  // log keeps what the user typed.
  prefix?: string
  shown?(chat: ChatDetail, context: ExtensionContext): boolean
  onChange?(on: boolean, chat: ChatDetail, context: ExtensionContext): void | Promise<void>
}

// A one-shot model call: no tools, no session. schema asks for JSON of that shape where the engine supports it.
// chatId: the chat it's for (a memory summary of that chat, a research run started in it), so the Inspector's Activity
// lists the call under that chat; without one it's listed as not tied to a chat.
export type CompletionRequest = { system: string; prompt: string; schema?: object; timeoutMs: number; chatId?: string }

// Why host.complete rejected, as the error's `kind`, when Kothar can tell. 'slept': the computer slept during the
// call, which cut it short; nothing is wrong with the engine or the request, so try again (without backing off).
// 'timeout': it ran its whole timeoutMs with the computer awake. 'offline': Kothar is offline (the computer says so,
// and the call wasn't made) or the call failed on the network; wait for host.whenOnline(), then try again, without
// reporting a failure. Any other failure has no kind.
export type CompletionErrorKind = 'slept' | 'timeout' | 'offline'

// An extension's chat is pinned, can't be renamed or deleted, and keeps no folders, files or AGENTS.md of its
// own. prompt: the id of one of the extension's prompts (where 'instructions') that holds these instructions, so the
// user can edit them in Settings; Kothar then sends the user's edit, else instructions.
export type ExtensionChat = { id: string; name: string; instructions: string; prompt?: string; seesAll?: boolean }

// name: what Kothar calls it, the email it's signed in as or "API key ending 1234" (accounts have no names of their own).
// provider: the model provider it signs in to, on engines with more than one (OpenCode); a model of one provider
// doesn't run on another's account.
export type ExtensionAccount = { id: string; name: string; signedIn?: boolean; provider?: string }

export type ExtensionAccounts = { engine: string; active: string; accounts: ExtensionAccount[] }

export type ExtensionRun = (
  command: string,
  args: string[],
  options?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; onStdout?: (chunk: string) => void },
) => Promise<{ code: number | null; stdout: string; stderr: string }>

// A long-running process an extension started with host.spawn.
export type ExtensionProcess = {
  // Its stdout as it arrives. To get stderr too, run it through a shell with 2>&1.
  onOutput(listener: (chunk: string) => void): void
  // stderrTail: the end of what it wrote to stderr.
  onExit(listener: (code: number | null, stderrTail: string) => void): void
  // Stops it and everything it started (its process group): SIGTERM, then SIGKILL if it hasn't gone after a grace.
  stop(): void
}

// chat: run it as that chat's own commands run, sandboxed to its space's work folder and checkouts unless the chat may
// edit anywhere. cwd defaults to the space's work folder, or / without a chat.
export type ExtensionSpawnOptions = { cwd?: string; env?: Record<string, string>; chat?: string }

// Plain files of the extension's own, in <main folder>/extensions/<id>/. Names are relative to that folder and can't
// leave it. Only for what's shared across spaces: what belongs to one space goes in its folder
// (ExtensionHost.chatStorage).
export type ExtensionStorage = {
  dir: string
  read(name: string): string | undefined
  // Writes the whole file: a crash or power cut leaves the old text or the new, never half. Returns once it's on disk.
  // later: returns before that, so Kothar never waits for the disk. read, list and append see the new text at once, but
  // a crash within moments can bring the old text back. For what's written often and can be made again, such as a cache.
  write(name: string, text: string, options?: { later?: boolean }): void
  // Adds to the end of the file, making it if it's missing.
  append(name: string, text: string): void
  remove(name: string): void
  // The files directly in a folder of it (the top without one), by name and size in bytes, sorted by name. Folders and
  // links aren't listed; a missing folder lists nothing. A chat's storage leaves out the core's own files.
  list(folder?: string): ExtensionStoredFile[]
}

export type ExtensionStoredFile = { name: string; size: number }

// Which of the user's model lists (Settings → Models) a chat runs on: Kothar's own Chat and Subagents, or a role an
// extension declares (Extension.modelRoles), such as Plan's 'planning'. A role no extension that's on declares is
// refused where a role is given (createChat, turnOptions); a chat already on one runs on the Chat list.
export type CoreModelRole = 'chat' | 'workers'
export type ModelRole = CoreModelRole | (string & {})

// A model list an extension adds to Settings → Models while it's on, for the chats it starts (host.createChat's role)
// or turns it runs (turnOptions' role), and for spawn_subagent's role in chats it's on for.
export type ExtensionModelRole = {
  // Lowercase letters, digits and dashes, starting with a letter. Not 'chat' or 'workers', and not another
  // extension's: the first to declare one keeps it, and a later one's is left out with an error. It's also the key
  // the list is saved under (settings.json models.<id>), so changing it drops the user's list. A community extension
  // should start it with its own id ('<extension id>-…') so it can't clash.
  id: string
  // Its name in Settings → Models and in spawn_subagent's description: "Planning".
  label: string
  // What runs on it, shown under its name: "Subagents started to plan."
  description?: string
}

export type NewChatSpec = {
  // The chat's name in the sidebar. A subagent started with a task may leave it out: it's named after its task, as
  // spawn_subagent names one.
  name?: string
  // Only with parentId: the subagent's first message, sent at once (or, over Settings → Agents › Subagents' limit, as
  // soon as a slot frees), just as spawn_subagent sends its task. Without it, send one with host.send.
  task?: string
  folders?: string[]
  files?: string[]
  // An engine that is on; without one, the chat follows its role's model list.
  engine?: string
  // Makes a child of this chat (see ExtensionHost.createChat).
  parentId?: string
  // A child's model list; only with parentId.
  role?: ModelRole
  // Only with parentId: the child's final reply isn't queued for its parent as a report and doesn't wake it. The
  // extension reads it in onTurnCompleted (TurnSummary.text, for the child's chat), for children whose work it gathers
  // itself, such as research subagents. It's still listed under its parent while it runs, and removed once it's done.
  quiet?: boolean
  // Only with quiet: the child's final reply is also logged in its parent's transcript as a subagent's report is (folded
  // like any subagent's, and in the parent's memory), so the user can read it, but it isn't queued for the parent's agent
  // and doesn't wake it. For quiet subagents the user may want to see, such as research subagents.
  showReport?: boolean
  // Only with parentId, in a space with git folders: 'own' gives the child a branch and worktree of its own per git
  // folder, made from the space's checkout, whose changes wait in its report for review (merge or discard); 'shared'
  // has it work in the space's checkouts. Absent: Settings → Agents › Subagents' default for a shown child, 'shared'
  // for a quiet one.
  checkout?: 'own' | 'shared'
  // Only with parentId and no engine: an engine id the child should not run on, such as its parent's, for a second
  // opinion from another provider. It runs on the first model in its role's list (Settings → Models) on another engine
  // that can run; when there's none, on its list as usual (host.chat(id).engine tells which it got).
  avoidEngine?: string
}

// A result of an extension's background work, for ExtensionHost.report.
export type ExtensionReport = { name: string; text: string; error?: string }

// Each extension gets a host of its own, so storage and notes know which extension they belong to.
export type ExtensionHost = {
  // A new chat; send it its first message with send. Without parentId it's a space, with its own folders and files.
  // With parentId it's a child of that chat, made exactly as spawn_subagent makes one: listed under its parent and
  // view only (the user can watch and stop it, not write to it), working in its space's work folder and checkouts,
  // seeing its parent's memory as it was at launch, on the models of `role` (default 'workers'). Its final reply joins
  // the parent's queue as a report and wakes it, and it is removed once it has reported. A child takes its folders from
  // its space (so no folders or files), can't have children of its own. Every
  // running child counts toward Settings → Agents › Subagents' limit, spawn_subagent's and extensions' alike; one
  // started over it waits with its first message queued and starts when a slot frees. With quiet, its reply comes to
  // the extension instead (NewChatSpec.quiet).
  createChat(spec: NewChatSpec): { id: string }
  // The permissions a space made now with createChat (no parentId) starts on: the profile's name, and what it lets run
  // without asking in a line, for telling the user before making one. Optional: hosts before it don't have it.
  newSpacePermissions?(): { name: string; about: string }
  // Sends a message as if the user typed it, queued behind a running turn. It's logged with from, the extension's id.
  send(chatId: string, text: string): void
  // Hands the chat's agent the result of background work it started, as a subagent's final reply reaches its lead: shown in
  // the transcript as a report under name, queued for the agent (after a running turn, or at once when the chat is idle)
  // and waking it, so it can tell the user. text is what the agent reads; error, why the work ended early, if it did.
  // For work an agent asked for and didn't wait on, such as a research run; not for chatter. Throws when the chat is
  // gone.
  report(chatId: string, report: ExtensionReport): void
  // Every chat the user can see, spaces and subagents.
  chats(): ChatDetail[]
  // The extension's spaceSettings for chatId's space (the chat itself, or the space a subagent is in), defaults filled
  // in.
  spaceValues(chatId: string): ExtensionValues
  // Saves one of the extension's spaceSettings for chatId's space, checked as Settings checks a global one, and draws
  // the extension's panels again.
  setSpaceValue(chatId: string, key: string, value: string | number | boolean): void
  // Whether the chat callerId may reach chatId, by the rule the core's list_chats, read_chat, send_message and
  // stop_chat use: a chat reaches its own subagents, and a chat that sees every chat (Home) also reaches every other chat
  // except other chats' subagents. No chat reaches itself. An extension tool learns its caller from run's `caller`; check
  // before reading or messaging a chat the caller named.
  reaches(callerId: string, chatId: string): boolean
  // Every chat callerId may reach, by the same rule.
  reachable(callerId: string): ChatDetail[]
  chat(chatId: string): ChatDetail | undefined
  // The usage engines reported for the chat, and for its space with every chat in it (ChatUsage), from the chats' usage
  // files.
  usage(chatId: string): ChatUsage
  // The chat's log, oldest first; `last` keeps only the newest entries.
  read(chatId: string, options?: { last?: number }): ChatEntry[]
  // The space the chat is in (the chat itself for a space).
  space(chatId: string): SpaceDetail | undefined
  // Decides on a finished subagent's changes in chatId's space, as the user does with the buttons under its report:
  // subagentId is a WorkerCheckoutDetail's worker. The same guards apply (a merge that would bring in others' work, or
  // conflicts, does nothing; done refuses while anything would be lost), and the space's chat gets the same note.
  // Never throws for a refusal: the result says why. Call it on the user's click, never on your own: it changes their
  // branches. Optional: hosts before it don't have it.
  reviewSubagent?(chatId: string, subagentId: string, action: SubagentReviewAction): Promise<SubagentReviewResult>
  // Asks a running turn to stop, as Stop does. For a subagent, that ends it: it reports what it has (quiet: to your
  // onTurnCompleted) and is removed, as stop_chat does.
  interrupt(chatId: string): void
  // An engine's saved accounts, in the order Settings lists them, or undefined if it keeps none.
  accounts(engine: string): ExtensionAccounts | undefined
  // Makes the account the engine's active one, for every chat. Turns already running keep theirs.
  useAccount(engine: string, accountId: string): void
  // Passes over the engine in model choice until `until` (ISO), for every chat, such as one whose every account hit its
  // usage limit: a chat runs on the first row of its model list (Settings → Models) on another engine that can run, and
  // its own pick on this engine waits until then. Idle chats move at once and come back when it's over; turns already
  // running keep theirs. A chat with nothing else that can run stays on the engine. A time already past ends the skip.
  // Optional: hosts before it don't have it.
  skipEngine?(engine: string, until: string): void
  // Sends the chat's last message again, ahead of anything queued.
  retry(chatId: string): void
  // Carries on the chat's last turn with a prompt from Kothar, as a turn of its own: the agent sees the turn so far
  // in its memory, the prompt isn't shown or logged as a message, and queued messages run after. The chat must be
  // idle, as it is in onLimitReached.
  continue(chatId: string, text: string): void
  // A short line in the chat's transcript, for the user. Agents don't see it. With panel, clicking it opens that
  // panel of this extension's, and with action too, then sends the panel that action (as if clicked in it), such as
  // which item to show. With card, it's drawn as a card instead (see ExtensionNoteCard), which stays in view when the
  // turn's steps fold away: for something the user will come back to, such as an artifact an agent made. With
  // replacesError, it shows in place of the error the chat's last turn ended with, which it got past (such as a usage
  // limit it switched around), and stays in view when the steps fold.
  note(chatId: string, text: string, options?: ExtensionNoteOptions): void
  // Says the extension changed something for the chat's running turn, such as a note an agent's tool wrote: it's
  // listed in the quiet changes line under the reply, with the files the turn changed, and kept there. Agents don't
  // see it. Called while the turn runs or from onTurnCompleted, it joins that turn's line; called while the chat is
  // idle, it gets a line of its own under the last reply. Report what the agent changed, not what the user did in a
  // panel. Optional: hosts before it don't have it.
  changed?(chatId: string, change: ExtensionChange): void
  // An error for the user, shown as one from a hook that throws is: after the extension's name. For background work.
  // retrying: the work retries on its own, so the error shows only in Debug mode (Settings → General → More) and is
  // otherwise only logged; one that reads as needing the user (a sign-in, a usage limit, an engine that's off) still
  // shows. Leave it out for an error that stops the work or that only the user can fix, such as a retry giving up.
  error(text: string, options?: { retrying?: boolean }): void
  // A system notification, such as "Reconnect gave up" or "The browser needs you". Kothar shows it as the other
  // notifications are (Settings → Appearance → Notifications): only while the user isn't looking at the chat, and a
  // burst becomes one. With chatId, clicking it opens that chat. Title and body are plain text, cut if long.
  notify(notification: { chatId?: string; title: string; body?: string }): void
  // Runs a command through the Machine, so it works wherever the core runs. Not sandboxed: it's the extension's own.
  run: ExtensionRun
  // Starts a long-running command through the Machine and returns once it's started, without waiting for it to end.
  // Unlike run, nothing times it out. Everything an extension started stops when the extension is turned off or Kothar
  // quits.
  spawn(command: string, args: string[], options?: ExtensionSpawnOptions): Promise<ExtensionProcess>
  storage: ExtensionStorage
  // Opens the user's terminal app (a new window or tab) at a folder on this computer, such as a process's working
  // folder. The folder must be in some space: one of its folders, its work folder or a checkout, or inside one. Rejects
  // with a short message for the user when it can't (no such folder, the terminal app is missing).
  openTerminal(path: string): Promise<void>
  // Shows a file or folder in Finder (on macOS; the file manager elsewhere), selected. Only inside Kothar's own folders:
  // the main folder, the work folder, and each chat's folders, files, work folder and checkouts. Rejects
  // with a short message for the user otherwise, or when the path doesn't exist.
  reveal(path: string): Promise<void>
  // Opens a file in the user's editor (the one picked in Settings), at line where the editor can. Only inside chatId's
  // folders, work folder and checkouts. Rejects with a short message for the user otherwise, or when it's not there.
  openInEditor(chatId: string, path: string, line?: number): Promise<void>
  // Adds a file to the chat's space (its folders and files), as the user adding it there does: it's pasted into the
  // instructions of the chat's next sessions and its subagents'. A subagent's goes to its space. Throws with a short message
  // for the user when it can't: no such file, it's already there, or the chat keeps no files (an extension's own chat,
  // such as Home).
  addContextFile(chatId: string, path: string): void
  // Adds a line to the end of the user's global instructions (the global AGENTS.md, Settings → Agents → About you),
  // which every chat gets. Kothar writes "- text" on a line of its own. The file is the user's: only in answer to the
  // user's own click in one of this extension's panels, such as "Move to About you"; never on the extension's own.
  // chatId is no longer used: a space keeps no instructions of its own (its memory keeps what the user said there), so
  // the line always goes to the global ones.
  addInstruction(text: string, chatId?: string): void
  // The user's global instructions (the global AGENTS.md, Settings → Agents → About you) as they are now, read-only; ''
  // when there are none, or the file can't be read just now. Such as for leaving out what they already say.
  globalInstructions(): string
  // Files of the extension's own that belong to one chat, in the chat's folder: they go when the chat is deleted. For a
  // space's data, chatStorage(spaceId), under a subfolder named for the extension (artifacts/, processes/). The
  // core's own files there (chat.json, log.jsonl, parent-view.md, attachments/) are out of reach. Once the
  // chat is gone, writes and appends are dropped.
  chatStorage(chatId: string): ExtensionStorage
  // Roughly how many tokens text adds to a message, by the one estimate every count in Kothar uses (characters / 4), so
  // a count an extension shows matches Settings → Tools and context. label: the count as Kothar writes it, "≈840" or
  // "≈1.2k". undefined while the user has Show token counts off (the default): show no count then. Each panel draws
  // again when the setting changes.
  estimateTokens(text: string): { tokens: number; label: string } | undefined
  // The chatStorage of every chat Kothar keeps, by chat id: spaces, subagents, and an extension's own chat
  // (Home) even while that extension is off and its chat isn't shown. For housekeeping across chats, such as how much
  // disk an extension's files take, or removing them; not for reading chats the user can't see.
  everyChatStorage(): { chatId: string; storage: ExtensionStorage }[]
  // The user's home folder, as the core sees it (tests and a remote machine can give another).
  home: string
  // The core's clock. Use it instead of Date.now() or new Date(), so tests and the core agree on the time.
  now(): Date
  // Times worded as the rest of Kothar words them, in the user's locale, with now on the core's clock unless given. Use
  // these rather than toLocaleString, so the same time reads the same in every list and panel (see TimeWords).
  time: TimeWords
  // The chat's log as numbered memory messages, oldest first.
  messages(chatId: string): MemoryMessage[]
  // The message at entry in the chat's log, if a message is there (see ExtensionMessage).
  message(chatId: string, entry: number): ExtensionMessage | undefined
  // One call to the model picked for summaries (Settings → Engines → More → Summaries; the cheapest by default), on
  // the user's own login, in Kothar's scratch folder. Rejects when no engine that is on can make one.
  complete(request: CompletionRequest): Promise<string>
  // Resolves once Kothar can reach the internet: at once when it can. Offline, it waits for the computer to say it's
  // back; offline only because calls failed on the network, it also resolves after a wait (30 s, doubling up to 5 min),
  // so the caller's own retry can find out. Kothar sends nothing to check. For background work after a call rejected
  // with kind 'offline' (CompletionErrorKind).
  whenOnline(): Promise<void>
  // Opens one of this extension's panels for the chat, without moving the user's focus: a dock panel slides in beside
  // the chat and a tab shows in the right sidebar, if the user is looking at that chat (or at a chat below it). A popup
  // isn't opened, since it would take over the window. For something new the user will want to see, such as an artifact
  // an agent just made; not for every change.
  showPanel(chatId: string, panel: string): void
  // Closes one of this extension's panels for the chat, if the user has it open there: a popup or a dock closes; a tab
  // stays. For a panel's own action that hands off elsewhere, such as a popup's Open beside chat; not to take a panel
  // away from the user unasked.
  closePanel(chatId: string, panel: string): void
  // Opens a chat in the window, as clicking it in the sidebar does, and moves the user there. Only in answer to the
  // user's own click in one of this extension's panels or cards, such as a row in a list of runs across chats; never
  // unasked (use notify or note for that). entry: scrolls to that entry of the chat's log (host.read's index) and
  // flashes it, such as the note that holds a run's card. panel: also opens one of this extension's dock panels beside
  // it. Throws for a chat the user can't see, or a panel that isn't a dock of this extension's.
  openChat(chatId: string, options?: { entry?: number; panel?: string }): void
  // Draws this extension's panels and commands for the chat again, and its open panels: call it when what they show
  // changed. Without a chat, for every chat.
  refresh(chatId?: string): void
  // An agent just needed what this extension's setup downloads and couldn't go on without it, as from a tool's run.
  // Kothar checks the setup again and, if it really isn't ready, shows its card in the Inbox with a Download button,
  // even if the user said Not now before. message: what for, in a few plain words for the user ("An agent tried to read
  // a YouTube video."), at most 160 characters. Nothing downloads until the user clicks. Calling it again while the card
  // shows does nothing. reason 'outdated' is for a download that's there but just failed at what it's for in a way a newer
  // version often fixes: the card then says name "may be out of date", with an Update button (ExtensionSetup.update).
  // Only after a real failure; never check for new versions on your own. Kothar ignores it for a day after a download or
  // update, as what's there is new. Needs "setup" in the manifest's uses. Optional: hosts before it don't have it, so call it as
  // host.setupNeeded?.(…).
  setupNeeded?(problem: ExtensionSetupProblem): void
  // Puts the chat in waiting for the user, as an unanswered permission request does: amber in the sidebar, with a bar
  // above the composer showing text and the buttons (a subagent's shows in its space too). Clicking one, or the user
  // sending the chat a message, calls the extension's onWaitAction. Only while the chat's turn runs, as from a tool's
  // run; calling it again replaces this extension's wait. It goes with endWait, when the turn ends, or when the
  // extension is turned off.
  // Called from onTurnCompleted or onSessionEnded (synchronously, before any await), it holds the chat after its turn
  // instead: the chat shows waiting, a subagent doesn't report yet and queued messages, the user's included, wait. The
  // hold ends with endWait, Stop or the extension turned off, and the chat then ends its turn as it would have (a
  // subagent reports, queued messages run); or with continue or retry, which carry the turn on.
  wait(chatId: string, wait: ExtensionWait): void
  endWait(chatId: string): void
  // The Processes tab's rows from every other extension that's on (Extension.processes) for the space, so an extension
  // that draws the tab can list them. processAction runs one of a row's actions in the extension that owns it;
  // processesChanged tells the extensions that draw them (onProcessesChanged) that this extension's rows changed.
  processes(spaceId: string): (ExtensionProcessRow & { extension: string })[]
  processAction(spaceId: string, extension: string, key: string, action: string): Promise<void>
  processesChanged(spaceId: string): void
  // Runs another extension's agent tool (ExtensionTool) as if chatId's agent called it, such as the Artifacts
  // extension's create_artifact, and returns what it returns. Only a tool that's on for that chat and offered to it
  // (as its agent would see it); rejects otherwise, or with the tool's own error. For handing work to another
  // extension through its public tools rather than its files. Browser's tools also need "browser" in the manifest's uses.
  // The Activity shows the calls made while the agent's call to one of this extension's own tools runs as one step,
  // folded under that call, rather than one row each.
  callTool(chatId: string, name: string, input: Record<string, unknown>): Promise<unknown>
  // Whether one of this extension's composerToggles is on for the chat (its default if the chat never set it). Throws
  // for a toggle the extension doesn't have. lastMessage: whether the chat's latest message was sent with it instead,
  // also between the turns that carry that message on, until setToggle ends it or a new message replaces it; what's
  // picked for the next message doesn't count. For a subagent, ask about the chat at the top (its lead's lead).
  toggled(chatId: string, toggle: string, options?: { lastMessage?: boolean }): boolean
  // Turns one of this extension's composerToggles on or off for the chat, as the user flipping it does, but without
  // calling onChange; the chip redraws. Off also ends it for the chat's latest message: a turn that carries it on
  // (continue, retry) no longer has the mode, as when the user approves a plan. lastMessage, with
  // off: ends it for that message alone, leaving what's picked for the next one.
  setToggle(chatId: string, toggle: string, on: boolean, options?: { lastMessage?: boolean }): void
  // One of this extension's prompts (Extension.prompts) as it's sent now: the user's edit from Settings, else its
  // default text. Throws for a prompt the extension doesn't declare.
  prompt(id: string): string
  // Tells the user something the extension did on its own, outside what the agent's tool calls show (it launched a
  // browser, handed one to the user, checked quotes): it's listed in the chat's Activity in the Inspector, labelled
  // with the extension's name. Kothar already lists the extension's model calls (complete), messages it sends
  // (send, continue, retry), chats it starts, account switches and tool calls (callTool), so don't repeat those.
  activity(event: ActivityInput): void
  // Whether another extension, by id, runs now: installed, on in Settings (a community one only while community
  // extensions are on) and with everything it requires on. False for an id Kothar doesn't know. Subagents are part of
  // Kothar, not an extension, so need no check. For features that turn on when another extension is there
  // (Extension.optionalDependencies); check it when the feature runs, not once at start.
  extensionEnabled(id: string): boolean
  // Shares an API under a capability name this extension declares in Extension.provides, for other extensions to get
  // with use. Call it in onStart (or later); it's withdrawn when the extension stops. Name the capability for what it
  // does ('research', 'notes'), not after the extension, so another extension can provide the same one instead.
  provide(name: string, api: unknown): void
  // The API a running extension provides under this capability name, or undefined if none does now. List the name in
  // optionalDependencies to hear (onDependencyChanged, with the name as id) when a provider comes or goes. Check it
  // when the feature runs, not once at start; the API is whatever its provider shared, so type it yourself.
  use<T = unknown>(name: string): T | undefined
  // Asks the user's leave for something the extension is about to do for the chat's running turn, such as calling a
  // tool it relays: as an engine's tool asks, through Kothar's own rules, then extensions' policies
  // (onPermissionRequested, this extension's too), else the permission card in the chat; recorded in the Activity with
  // the rule that answered. changes: it may change something, so a read-only turn refuses it (default true). Rejects
  // when the chat has no turn running; an unanswered request is denied when the turn ends. userOnly: for what no rule
  // should wave through, such as handing an agent new folders: only the user answers, on the card, so no switch (Use MCP
  // tools without asking), rule or extension's policy does. Allow all still approves it, except in a read-only turn,
  // where the card asks rather than the turn refusing. Kothar versions before userOnly ignore it.
  requestPermission(chatId: string, request: ExtensionPermissionRequest, options?: { changes?: boolean; userOnly?: boolean }): Promise<ExtensionPermissionAnswer>
  // Asks the user one to four multiple-choice questions in the chat's running turn, on the same card an engine's own
  // questions use: the chat shows waiting, the card is in the Inbox, and the user can type their own answer too. Resolves
  // with the answers keyed by question text (the labels picked, then any typed text), or undefined when the turn ends or
  // stops first. Rejects when the chat has no turn running, or the questions aren't valid (see ExtensionQuestion).
  // Optional: hosts before it don't have it.
  askUser?(chatId: string, questions: ExtensionQuestion[]): Promise<Answers | undefined>
}

// A question for host.askUser: 2 to 6 options with a short label (120 characters at most) and an optional
// description; header, a word or two shown above it (40 characters); multiSelect lets the user pick several. Each
// question's text is its own, since answers are keyed by it.
export type ExtensionQuestion = {
  question: string
  header?: string
  options: { label: string; description?: string }[]
  multiSelect?: boolean
}

// Something Kothar or an extension did on its own, outside the agent's own tool calls (Extension.onActivity).
// kind: 'model' (a model call outside the chat's turn), 'permission' (a request answered, and which rule answered it),
// 'turn' (how an extension changed a turn: read only, another model list, a toggle that was on, a rewritten message),
// 'worker' (a chat started or sent a message by an extension, such as a quiet subagent), 'tool' (an extension called
// another's tool), 'retry' (a turn carried on or run again), 'account' (an account switch), 'other' (anything else,
// such as an extension launching its browser: give it a label).
export type ActivityKind = 'model' | 'permission' | 'turn' | 'worker' | 'tool' | 'retry' | 'account' | 'other'
export type ActivityEvent = {
  id: string
  at: string
  // The chat it's about; none for a model call not tied to a chat.
  chatId?: string
  // The chat's turn running then (SentTurn.turn), if any.
  turn?: string
  kind: ActivityKind
  // A short name for what it is, shown in place of the kind's own and filtered by, such as "Browser" (up to 40
  // characters).
  label?: string
  // Who did it: Kothar itself (no extension), or an extension by id and name.
  by: { extension?: string; name: string }
  title: string
  detail?: string
  // A model call's model, and what it was sent, labelled as in SentSection.
  model?: string
  sections?: { label: string; text: string }[]
  result?: string
  error?: string
  // A permission request: how it was answered, and the rule that answered it.
  decision?: 'allowed' | 'denied'
  rule?: string
}
export type ActivityInput = { kind: ActivityKind; title: string; chatId?: string } & Partial<
  Pick<ActivityEvent, 'label' | 'detail' | 'model' | 'sections' | 'result' | 'error'>
>

// How a note shows (host.note). card: title in bold, then text, with a badge (such as a kind) and a quieter detail
// (such as a version) beside it. Each is plain text, cut if long.
// buttons: up to three icon buttons at the card's end, for the quick things a card is opened for, such as an
// artifact's Expand and Open in browser; the click on the rest of the card still opens the note's panel. Each sends
// action to panel (the note's when absent) and then opens that panel, as a click on the card does; open: false only
// sends it. label names it for screen readers and on hover, with hint after it when given. keys: pressing them while
// focus is on the card (or one of its buttons) presses the button, as ExtensionMenuItem.keys does, by the same rules;
// they show after its name on hover.
export type ExtensionNoteCard = { title: string; badge?: string; detail?: string; buttons?: ExtensionNoteCardButton[] }
export type ExtensionNoteCardButton = {
  label: string
  icon: ExtensionIconName
  action: ExtensionAction
  panel?: string
  open?: boolean
  hint?: string
  keys?: string
}
// view: the note is a live card the extension draws, one of its noteViews by id, for key (what it shows, such as a
// run's id). text is what shows when the extension can't draw it (it's off, or left out of the chat).
// replacesError: the note says how the chat got past the error its last turn ended with, such as a usage limit it
// switched around (onLimitReached). That error's red line no longer shows, and the note stays in view, in its place,
// when the turn's steps fold. A note with nothing to replace shows as any other.
export type ExtensionNoteOptions = {
  panel?: string
  action?: ExtensionAction
  card?: ExtensionNoteCard
  view?: ExtensionNoteViewRef
  replacesError?: boolean
}
export type ExtensionNoteViewRef = { id: string; key: string }

// One thing a turn changed, as the changes line under its reply lists it. kind groups and counts it ('file' is the
// core's own; an extension's is its own word, such as 'note' or 'rule'), and plural names more than one (kind + 's'
// without it). label is what the row says, detail a quieter word beside it ("new", "v3"). count: how many things it
// stands for (one row of a view can list several), 1 without it. added and removed: lines, for a file or anything
// else with counts.
// An extension's: extension is its id, and panel and action say what a click opens (as a note's do). view: one of its
// noteViews, drawn for key inside the opened line, for live state such as Undo; label stands in for it while the
// extension can't draw it (it's off or gone).
// A file's: path is where it is, folder the folder it's shown in (its space folder, else its own); state says it's
// new or deleted; diff is its index among the turn's kept copies (absent when none were kept: binary, too big,
// unreadable or gone); by: 'command' when a shell command changed it, not an edit tool.
export type ChangeItem = {
  kind: string
  plural?: string
  label: string
  detail?: string
  count?: number
  added?: number
  removed?: number
  extension?: string
  panel?: string
  action?: ExtensionAction
  view?: ExtensionNoteViewRef
  path?: string
  folder?: string
  state?: 'new' | 'deleted'
  diff?: number
  binary?: true
  big?: true
  by?: 'command'
}

// What an extension reports it changed in a chat's turn (host.changed), as the changes line under the reply lists it.
// kind is one word for what it is, such as 'note', 'artifact' or 'rule' (never 'file': files are the core's own), and
// plural its plural when adding s is wrong. label names the thing as the user knows it ("Trip ideas", "Remembered:
// …"), detail adds a word ("new", "v3"). panel and action: what clicking the row opens, as a note's panel and action
// do. view: one of the extension's noteViews, drawn for key in the opened line, for live state and its button (such
// as a rule's Undo); label stands in for it while the extension can't draw it. count: how many things the row stands
// for, when its view lists several (a turn's saved rules).
export type ExtensionChange = {
  kind: string
  plural?: string
  label: string
  detail?: string
  count?: number
  added?: number
  removed?: number
  panel?: string
  action?: ExtensionAction
  view?: ExtensionNoteViewRef
}

// A live card in the transcript, drawn by the extension as a panel is, such as a research run's progress: host.note
// with { view: { id, key } } puts one in a chat, and it stays in view when the turn's steps fold. render draws it for
// that key whenever it shows, and again whenever the chat's extensions draw (host.refresh(chatId)), so it updates
// live; buttons in it come back to onAction with the same key, then it draws again. Keep render quick: every card of
// this view in the open chat draws each time.
// searchText: the card's words as Search (⌘O) finds them, one block per line; nothing when the card has none to find (the
// thing it showed is gone). Without it the card can't be found. Called for each of its cards on every search, so keep it
// quick and synchronous.
// waiting: whether the card waits for the user's answer now (its buttons approve or refuse something). While it does,
// it's drawn as an approval is, with an amber edge; once it doesn't, it's a plain card. Asked at each draw, after render;
// keep it synchronous. A Kothar without it draws a plain card.
export type ExtensionNoteView = {
  id: string
  render(key: string, chat: ChatDetail, context: ExtensionContext): ExtensionView | Promise<ExtensionView>
  onAction?(action: ExtensionAction, key: string, chat: ChatDetail, context: ExtensionContext): void | Promise<void>
  waiting?(key: string, chat: ChatDetail, context: ExtensionContext): boolean
  searchText?(key: string, chat: ChatDetail, context: ExtensionContext): string | undefined
}

// What waits for the user on a chat: a short line saying what's needed, and its buttons.
// closes: the button answers the wait for good, such as Done. Clicking it ends the wait at once, in the UI and in the
// core, before onWaitAction runs, so the bar goes the moment it's clicked, whatever slow work the extension then does,
// and a second click finds nothing to answer. Without it the wait stays until the extension calls endWait.
// confirm: asks first, as a button view's confirm does; the wait is answered only if the user confirms.
// inbox: the button shows only on the wait's card in the Inbox, not in the bar above the chat's composer, for an answer
// that's handy from afar and safe to give without opening the chat. An inbox button that's
// also primary is the Inbox card's one primary; the bar's primary shows as a quiet (ghost) button beside it there.
export type ExtensionWaitButton = {
  id: string
  label: string
  primary?: boolean
  hint?: string
  closes?: boolean
  inbox?: boolean
  confirm?: { text: string; body?: string; ok?: string; danger?: boolean }
}
// goesOn: the chat goes on by itself when the wait is over (a pause until a usage limit resets), so the user needn't
// answer: it's drawn as one calm line above the box rather than a card asking for them, never badges the Inbox, and the
// box says a message is sent now instead. keep: a wait that holds the chat after its turn outlives a restart: the chat
// comes back held with it, waiting (a subagent doesn't report), until the extension ends it. The extension keeps what
// it needs to pick it up again in its own storage; a kept wait whose extension isn't on at the next start ends then.
export type ExtensionWait = { text: string; buttons: ExtensionWaitButton[]; goesOn?: boolean; keep?: boolean }

// How the user answered a wait: a button, or a message they sent the chat instead (it still goes to the agent).
export type ExtensionWaitAnswer = { button: string } | { message: string }

// Something of an extension's own that runs in a space, such as its browser, listed in the Processes tab beside the
// commands agents start. actions are buttons on the row; each comes back to the extension's onProcessAction.
export type ExtensionProcessRow = {
  key: string
  label: string
  detail?: string
  // When it started (epoch ms), for a live uptime.
  since?: number
  dot?: ExtensionTone
  hint?: string
  actions: { name: string; label: string; hint?: string; primary?: boolean }[]
}

export type ExtensionContext = { values: ExtensionValues; host: ExtensionHost }

// An MCP server set up in another app, as its config file has it (Extension.importSetup). file: that config file; app:
// the app, when it isn't the engine itself. A value taken from the user's shell comes as ${NAME}.
export type SetupImportServer = {
  name: string
  file: string
  app?: string
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

// A slash command another app keeps as a Markdown prompt in a commands folder (Claude Code's, Codex's prompts,
// Cursor's), brought over as a skill. name: its file name without .md; description: its front matter's, or its first
// line; argumentHint: its front matter's argument-hint; body: the prompt after the front matter, with $ARGUMENTS, $1,
// $2… where the user's words went; app: the app's name, absent for Claude Code's.
export type SetupImportCommand = { name: string; file: string; description: string; body: string; argumentHint?: string; app?: string }

// What Import from your setup hands extensions: the servers, skill folders (to link live) and commands (to copy as
// skills) the user picked. projectFolders: the picked project folders whose own servers the user ticked to bring too
// (SetupFound.projectServers), read now and not before; empty unless they did.
export type SetupImport = { mcpServers: SetupImportServer[]; skillFolders: string[]; commands: SetupImportCommand[]; projectFolders: string[] }

// What an extension finds of the user's setup in an app that isn't one of Kothar's engines (Extension.findSetup), for
// Import from your setup to offer beside what the engines found. source: the app's name, shown on each row ("Cursor");
// mcpServers: its servers; skills: its skill folders and how many skills each holds now; projectServers: the file a
// project folder may keep its own servers in (".cursor/mcp.json"), which the dialog offers to read from the folders the
// user imports, on Import; folders: the project folders it opened lately (absolute paths) and when (ISO), offered as
// spaces; commands: its slash commands, offered as skills. Read only config files under the home folder's own config
// folders (~/.cursor, the app's Application Support folder), never Documents, Desktop or Downloads, which macOS guards
// with a prompt.
export type SetupFound = {
  source: string
  mcpServers?: SetupImportServer[]
  skills?: { path: string; count: number }[]
  projectServers?: string
  folders?: { path: string; at: string }[]
  commands?: SetupImportCommand[]
}

// What an extension did with an import: what it took, and what it left and why, one short line each.
export type SetupImportResult = { done: string[]; skipped?: string[] }

// account is the one the turn ran on, absent if the engine keeps no accounts; the active account may have changed
// since. model is the one the turn ran on, in the engine's own id, absent if Kothar didn't pick one. resetsAt is ISO, if the engine said. output: the engine had written, thought or called a tool since the
// chat's last message (across continuations), so sending that message again would redo work.
export type LimitReached = {
  chat: ChatSummary
  engine: string
  account?: string
  model?: string
  message: string
  resetsAt?: string
  output: boolean
}

// A turn as it started: the message the user (or an extension) sent, before any transform. A continuation has
// continued.
export type TurnStart = { chat: ChatDetail; text: string; continued: boolean }

// Why a turn failed, so extensions needn't read engines' error text: Stop (interrupted), a usage or rate limit
// (rate_limit), the connection (network), the engine's service overloaded or down (overloaded, as 502/503/504/529), the
// account's login expired or refused (auth), or anything else (other). Each adapter reads its own engine's errors;
// absent when nothing labelled the error.
export type TurnErrorKind = 'interrupted' | 'rate_limit' | 'network' | 'overloaded' | 'auth' | 'other'

// A turn as it ended. text is its last reply; files are the paths its edit tools named, in order, without repeats.
// errorKind is set with error: see TurnErrorKind. resetsAt (ISO): the turn ran into its account's usage limit and the
// engine said when it lifts (as LimitReached's).
export type TurnSummary = {
  chat: ChatDetail
  error?: string
  errorKind?: TurnErrorKind
  resetsAt?: string
  text: string
  tools: { name: string; kind: ToolKind; summary: string; path?: string; isError?: boolean }[]
  files: string[]
}

// One report of usage as Kothar keeps it, in usage.jsonl in the chat's folder (or the main folder, for a one-shot call
// no chat asked for): a turn's model calls (source 'turn', with turn: the id the Inspector knows the turn by, SentTurn.turn)
// or one host.complete call (source 'complete', with extension: whose call it was).
export type UsageRecord = Usage & {
  at: string
  engine: string
  source: 'turn' | 'complete'
  chatId?: string
  turn?: string
  extension?: string
}

// Usage added up. turns and calls count the reports of each source; unpriced, those with tokens but no cost (Codex's),
// so a total cost can say it leaves some out.
export type UsageTotals = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  turns: number
  calls: number
  unpriced: number
}

// A chat's usage: its own reports (chat), its subagents' (workers: those running and those since removed, whose reports
// move up to the chat as they go), and its space's (the space's own chat and every chat below it, removed subagents
// included). A deleted space takes its reports with it.
export type ChatUsage = { chat: UsageTotals; workers: UsageTotals; space: UsageTotals }

// What Extension.onUsage gets: the report, and the chat it's for (absent for a one-shot call no chat asked for).
export type UsageReport = { usage: UsageRecord; chat?: ChatDetail }

// message is shown to the agent when the request is denied.
export type PermissionVerdict = { allow: boolean; message?: string }

// How one turn of a chat runs, set by an extension as the turn starts (Extension.turnOptions). It can only make a turn
// stricter, or pick the model list it runs on; nothing here gives a turn more than the chat's own settings do.
// - readOnly: the turn may read but change nothing. Kothar enforces it, not the agent: where the chat is sandboxed,
//   nothing in the work folder, checkouts or folders is writable (only the session's scratch .tmp folder and the
//   engine's own state); edit requests are refused; a command is refused unless Kothar can tell it only reads; and the
//   engine is started read-only where it has such a mode (Codex's read-only sandbox, OpenCode's edits denied, Claude
//   Code's edit tools off). Reads, searches and fetches are answered as the chat's switches say. These refusals are the
//   core's, so no extension's onPermissionRequested can allow them.
// - reason: what the agent is told when a request is refused for readOnly, such as "Plan first is on: …".
// - role: the turn runs on this model list (Settings → Models) when the user has put models in it; otherwise on the
//   chat's own model, as usual. The chat's saved engine and model don't change.
export type TurnOptions = { readOnly?: boolean; reason?: string; role?: ModelRole }

export type ExtensionTool = {
  name: string
  description: string
  // A JSON Schema of an object. Kothar reads type, properties, required and the usual keywords; one it can't read
  // leaves the tool out of the session, and the error goes only to Kothar's log.
  inputSchema: { type: 'object'; properties?: Record<string, object>; required?: string[]; [keyword: string]: unknown }
  // Whether the chat's agent gets the tool. One that's missing or throws leaves the tool out, and its error shows.
  offered(caller: ChatSummary): boolean
  // caller: the chat whose agent called the tool. host.reaches(caller.id, …) says which chats it may act on.
  // signal: aborted once nobody waits for the answer: the user stopped the turn, it ended, or the engine gave up on the
  // call. Hand it to what takes one (fetch) or check signal.aborted before each step that changes something, for a tool
  // that may take long or shouldn't act after Stop. What run returns or throws after that goes nowhere. For a tool run
  // through host.callTool, it's that of the agent's call the calling extension is answering. Missing when no agent's call
  // is behind it, and in an older Kothar: write signal?.aborted.
  run(input: Record<string, unknown>, call: { caller: ChatSummary; values: ExtensionValues; host: ExtensionHost; signal?: AbortSignal }): unknown
  // 'mcp': run returns an McpToolResult, passed to the agent as it is (pictures and all) instead of as text. For an
  // extension that relays another MCP server's tools.
  result?: 'mcp'
  // A page shown under the call's row in the chat, such as an MCP App's: see ToolFrameSource.
  frame?: ToolFrameSource
  // Where Settings → Tools and context lists it, under the extension: such as the MCP server it's relayed from. None:
  // straight under the extension.
  group?: string
}

// How a tool's call gets a page under its row in the chat: render runs once run has returned (not for an MCP result
// with isError), with what it returned, before the agent gets it; undefined shows none. The page is kept with the chat,
// so it draws again after a restart. It runs as an html view's page does (sandboxed, no reach into Kothar), and talks to
// the window by the MCP Apps protocol (ui/initialize, tool input and result, size, links, messages). request answers the
// page's tools/call and resources/read, with params as the page sent them: { result } goes back to it, and { ask } (what
// it would do, in words, such as "Run refresh on Weather") shows Allow and Deny under the page; Allow sends the same
// request again with approved true. A throw is the page's error. Without request, the page's requests are refused.
export type ToolFrameSource = {
  render(
    input: Record<string, unknown>,
    result: unknown,
    call: { caller: ChatSummary; values: ExtensionValues; host: ExtensionHost },
  ): ToolFrame | undefined | Promise<ToolFrame | undefined>
  request?(
    method: 'tools/call' | 'resources/read',
    params: Record<string, unknown>,
    call: { caller: ChatSummary; values: ExtensionValues; host: ExtensionHost; approved: boolean },
  ): ToolFrameReply | Promise<ToolFrameReply>
}

// A tool call's page. label: who it's from, shown above it and to screen readers ("Weather: Forecast"). tool: the tool
// as the page's server lists it, which the page is told it came from. csp: origins the page may load from or connect to
// (https:, wss: for connect, http://localhost and 127.0.0.1; *.example.com for subdomains); others are dropped, and
// without them nothing loads or connects. border: draw a border round it (default true). result: what the page gets as
// the call's result, when it isn't what run returned.
export type ToolFrame = {
  html: string
  label: string
  tool?: { name: string; description?: string; inputSchema?: Record<string, unknown> }
  csp?: { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] }
  border?: boolean
  result?: unknown
}

export type ToolFrameReply = { result: unknown } | { ask: string }

// A page under a tool call's row (ToolFrame), as the call's log entry names it: the extension it's from and its own id.
export type ToolFrameRef = { id: string; extension: string; label: string }

// What an MCP tool call returns (the MCP spec's CallToolResult): content blocks such as { type: 'text', text } or
// { type: 'image', data, mimeType }, and isError for a failure the agent should see.
export type McpToolResult = { content: { type: string; [key: string]: unknown }[]; isError?: boolean; structuredContent?: Record<string, unknown> }

// A permission an extension asks for (host.requestPermission), as an engine's tool asks for one: name and summary as
// the card shows them, kind (default 'mcp') for the core's rules, input as the card's detail. buttons: the card asks
// "<name>?" with these labels (40 characters at most) in place of Approve and Deny, so name is what a yes does, such as
// 'Publish "Notes"'. danger: the yes can't be undone, so it's red.
export type ExtensionPermissionRequest = {
  name: string
  summary: string
  kind?: ToolKind
  input?: unknown
  path?: string
  command?: string
  buttons?: { allow: string; deny: string; danger?: boolean }
}
// The answer, and the rule that gave it as the Activity names it ("You", "Read-only turn", an extension's name, …).
export type ExtensionPermissionAnswer = { allow: boolean; rule: string; message?: string }

export type McpServer = {
  name: string
  command: string
  args?: string[]
  env?: Record<string, string>
  allowTools?: boolean
}

// What a fresh session sees of its chat's history. The core asks the first extension that's on with a memory; with
// none, it sends a window of the latest messages in full and says how many older ones it dropped. tools: the session
// has the Kothar MCP server, so the extension's tools (such as a zoom) reach it.
export type ExtensionMemoryRequest = { chat: ChatDetail; messages: MemoryMessage[]; tools: boolean }
// A view split for the prompt cache. stable: the older part, which should stay byte for byte the same from one message
// to the next (rebuild it in rare, large steps); Kothar puts it at the very end of the session's instructions, where
// engines cache it and re-read it cheaply. recent: the messages since, put before the new message. Either may be ''.
export type ExtensionSplitView = { stable: string; recent: string }
export type ExtensionMemory = {
  // The history, oldest first, put before the new message as "This is the conversation so far", or split for the
  // prompt cache (ExtensionSplitView). Also called for a subagent's frozen view of its parent at launch, with the
  // parent's chat and messages (a split view is joined into one text there).
  view(request: ExtensionMemoryRequest, context: ExtensionContext): string | ExtensionSplitView
  // How to read the view, for the session's instructions, where the memory goes: after extensions' instructions, before
  // the chat's context.
  instructions?(request: ExtensionInstructionsFor, context: ExtensionContext): string | undefined
}

export type ExtensionSession = { chat: ChatSummary; workDir: string; sandboxed: boolean; values: ExtensionValues }

// A block of text an extension keeps in front of every session of a chat, among the chat's context items
// (Extension.contextInstructions), such as a short list of house rules.
export type ExtensionContextInstruction = {
  // Its name, as the Inspector and Settings → Tools and context label it ("House rules").
  title: string
  text: string
  // Where it goes among the chat's context items. 'after-agents' (the default): right after the user's instructions
  // (About you and files linked from other apps), before the space's folders and files, so the user's own instructions
  // come first and the agent reads the block next to them. 'before-agents': before the first context item.
  place?: 'before-agents' | 'after-agents'
  // Where the user sees what it adds to every message. 'context' (the default): Settings → Tools and context counts it
  // among the instructions. 'own': a panel of the extension's own counts it too, and Settings lists it by its title
  // under In every message.
  counted?: 'context' | 'own'
}


// A session about to start. tools: it has the Kothar MCP server, so the extension's tools are offered to it.
export type ExtensionInstructionsFor = { chat: ChatDetail; tools: boolean }

// progress runs from 0 to 1.
// A setup can depend on the extension's settings: it is checked again whenever one changes.
// context: the extension's values and host, as its other hooks get them, such as host.storage.dir for a folder to
// install into. Its calls need the same uses as anywhere else. It's the last argument, so a setup that ignores it still
// works.
// The user hears of a setup that isn't ready without opening Settings: asked once they turn the extension on, then a card
// in the Inbox until it's ready or they say Not now (host.setupNeeded brings it back). description is a sentence or two,
// shown under it. summary: what it downloads and how big, in a few words that follow "needs", such as "yt-dlp and
// Whisper, about 300 MB"; without one, Kothar says "needs an extra download" and shows the description.
export type ExtensionSetup = {
  description: string | ((values: ExtensionValues) => string)
  summary?: string | ((values: ExtensionValues) => string)
  check(run: ExtensionRun, values: ExtensionValues, context: ExtensionContext): Promise<{ ready: boolean; message?: string }>
  install(
    run: ExtensionRun,
    report: (update: { text?: string; progress?: number }) => void,
    values: ExtensionValues,
    context: ExtensionContext,
  ): Promise<void>
  // Replaces what's installed with its newest version, once the user clicks Update (host.setupNeeded with 'outdated').
  // Called as install is; what's there should keep working until the new one is in place, as agents may use it
  // meanwhile. Returning with nothing newer to get is fine. Without it, Update runs install.
  update?: ExtensionSetup['install']
}

// Why an extension's setup is in the way right now (host.setupNeeded). 'missing': what it downloads isn't there.
// 'outdated': it's there, but just failed, and may be out of date. name: what may be, such as "yt-dlp".
export type ExtensionSetupProblem = { reason: 'missing'; message?: string } | { reason: 'outdated'; name?: string; message?: string }

// A panel's UI, as data: the extension's core side builds it and the UI draws it with Kothar's own controls, so a panel
// looks like the rest of Kothar in every theme and runs no code in the window. Actions come back to the panel's
// onAction. hint: a few words shown on hover, after a pause: an icon-only control's name, a shortened name in full, or a
// consequence that doesn't fit on screen. One that only repeats the control's own label or text isn't shown. A form
// field's hint is the exception: it's a line under the field.
export type ExtensionTone = 'normal' | 'muted' | 'faint' | 'accent' | 'success' | 'warning' | 'error'

// key: set by Kothar on an editor's change, keep and paste: the key of the editor the text was typed in. By the time the
// action comes, another text can be open, so save by it. An older Kothar doesn't send it.
export type ExtensionAction = { name: string; value?: ExtensionJson; key?: string }

export type ExtensionJson = string | number | boolean | null | ExtensionJson[] | { [key: string]: ExtensionJson }

export type ExtensionListItem = {
  key: string
  // Never cut: it wraps between words when the row is short of room (a mono label may break anywhere, like a path).
  // The detail and excerpt give way first.
  label: string
  // For rows that are prose, such as a plan's steps: in a narrow list (under about 360 px) the row's button and link go
  // under the label instead of beside it. A switch (button.switch) stays beside it, at the row's end, at any width.
  wrap?: boolean
  // One line, for a short list of places such as bookmarks: the label is cut with … after the last word that fits
  // instead of wrapping (the whole label shows on hover, only when it's cut), and the detail stays whole beside it at
  // any width.
  oneLine?: boolean
  // A second, quieter column at the end of the row, for something short such as a count or a status. The label wins:
  // the detail takes at most about a third of the row, and in a narrow row (under about 360 px) it goes under the label
  // instead. Long text is cut (whole on hover); use description for a sentence.
  detail?: string
  // A sentence or two under the label, such as what a catalog entry does. Wraps to two lines, whole on hover.
  description?: string
  // A live time since this moment (epoch ms), such as an uptime, in place of detail. The UI ticks it itself, so the
  // extension needn't redraw the panel to keep it current. Shown as 5s, 2m 5s, 1h 2m, 1d 1h.
  since?: number
  mono?: boolean
  // The label is a file path: when the row is narrow it's cut from the left of its folders, so the file's name stays
  // in view ("…/browser/package.json"), and drawn mono. The whole path shows on hover.
  path?: boolean
  badges?: { text: string; tone?: ExtensionTone; hint?: string }[]
  // A status dot before the label, in this tone.
  dot?: ExtensionTone
  // A link at the end of the row, apart from its action.
  link?: { text: string; url: string }
  selected?: boolean
  action?: ExtensionAction
  // Clicking the row (or Enter on it) opens this kothar: link, as a link view's url does, such as
  // kothar:marketplace/skill/<id> for a row that stands for one skill; action and popup are then ignored. Where the
  // link can't be opened the row is plain. The row's button (such as its switch) stays apart.
  url?: string
  // Also opens this extension's popup panel (ExtensionPanel.placement 'popup') with this id, after the row's action is
  // sent, as a button's popup does. For a row that stands for something long, such as a diff, a report or a log: the
  // right sidebar is a menu, so the row opens the thing in a popup instead of unfolding it there.
  popup?: string
  hint?: string
  // Parts of the label to highlight, such as what a search matched: [start, end) character ranges.
  marks?: [number, number][]
  // A quieter line under the label, such as the line of text a search matched, with its own highlighted ranges.
  excerpt?: { text: string; marks?: [number, number][] }
  // A small button at the end of the row, apart from its action, such as "Link" on a mention. icon: drawn as that icon
  // alone, label its name for screen readers. pressed: a toggle, on or off, such as a file's Read tick; it says so to
  // screen readers (aria-pressed), and an icon toggle is drawn faint when off and in the accent colour when on.
  // switch: drawn as the standard on/off switch instead, as on a button view (pressed is on); the row's own click (its
  // action) stays apart, such as opening the thing's options, so only the switch toggles.
  button?: { label: string; action: ExtensionAction; hint?: string; icon?: ExtensionIconName; pressed?: boolean; switch?: boolean }
  // The user can rename the row, in a list with rename set: its pencil (shown over its time on hover or keyboard focus),
  // Rename on a right-click, or F2 on it, and its label becomes a text
  // field in place, starting with value (the name the user gave it, '' for none) and placeholder greyed in it while
  // empty (what the row says without a name). Enter sends the list's rename action; Esc puts the row back unchanged.
  rename?: { value: string; placeholder?: string }
}

// An entry of a menu view: acts as a button does (confirm and pick too; an entry whose pick has no picker, in a
// browser tab, is disabled, with "Needs the desktop app" on hover). checked: a tick before it, such as the order a list is in. danger colours it red.
// { type: 'divider' } draws a line between groups.
export type ExtensionMenuItem =
  | {
      label: string
      action: ExtensionAction
      hint?: string
      disabled?: boolean
      checked?: boolean
      danger?: boolean
      confirm?: { text: string; body?: string; ok?: string; danger?: boolean }
      pick?: { kind: 'folder' | 'file'; title?: string }
      // The entry's keys, such as 'Mod+Shift+C' (Mod is ⌘ on macOS, Ctrl elsewhere). They're shown at the end of its
      // row in an actions list, and pressing them while focus is in the panel the view is in runs the entry, as a click
      // does (confirm and pick included). They need Mod, Ctrl or Alt. Keys an app shortcut already has, and the
      // text-editing ones (⌘C, ⌘V, ⌘Z, ⌘A…), are left off, so pick free ones.
      keys?: string
      // Also opens this extension's popup panel (ExtensionPanel.placement 'popup') with this id, after the action is
      // sent, as a button's popup does: for an entry that opens something at full size, such as an artifact's Expand.
      popup?: string
      rename?: never
    }
  // Rename: opens the in-place name field of the heading in the same panel whose rename is this action name
  // (ExtensionView 'heading'), as F2 or a double-click on it does. Nothing is sent until the user saves the name.
  | { label: string; rename: string; hint?: string; disabled?: boolean; keys?: string; action?: never; confirm?: never; pick?: never; danger?: never; checked?: never; popup?: never }
  | { type: 'divider' }

export type ExtensionView =
  // header: a tab's own actions, drawn as icon buttons and ⋯ menus on the tab's title line, right-aligned (a button
  // with an icon shows only it, its label naming it for screen readers and on hover). Read only on the stack a tab's
  // render returns; elsewhere it's ignored. Use it for actions about the whole tab, such as Refresh.
  // gap: 4, 8, 12 or 20 px between children (normal when unset): relaxed between groups inside a section, loose
  // between sections.
  // maxHeight: at most this tall (px); past it the children scroll inside, and the top and bottom edges fade where
  // there's more to see. For a list that can grow long in a narrow panel, such as a section's rules.
  // group: names the stack as one group of a tab, such as a list of summary cards: a quiet label (small mono capitals)
  // sits 8 px above its children, and a section in it draws as a soft filled card of its own, with no line above it.
  // Put groups in a stack with gap 'loose', so space alone tells them apart.
  | {
      type: 'stack'
      children: ExtensionView[]
      gap?: 'tight' | 'normal' | 'relaxed' | 'loose'
      maxHeight?: number
      group?: string
      header?: (Extract<ExtensionView, { type: 'button' }> | Extract<ExtensionView, { type: 'menu' }>)[]
    }
  // With justify 'between' and markdown first, the text wraps in the room the rest leaves, and the rest (a badge, a switch)
  // stays on its first line.
  | { type: 'row'; children: ExtensionView[]; justify?: 'start' | 'between' | 'end' }
  // rename: the heading names the thing the panel shows (a popup's open note or artifact), and the user can rename it in
  // place, as Finder does: F2 on it, a double-click on it, or a menu entry with this rename (ExtensionMenuItem) turns
  // the text into a field with it selected. Enter or clicking away sends this action with the new name, trimmed, as its
  // value; Esc, an unchanged name or an empty one sends nothing. Only for a heading whose click does nothing else.
  | { type: 'heading'; text: string; hint?: string; rename?: string }
  // copy: a button beside it that copies the text, such as a path. reveal: a Show in Finder button for the path the text
  // is, by host.reveal's rule (a path outside Kothar's folders shows an error when clicked).
  | {
      type: 'text'
      text: string
      tone?: ExtensionTone
      mono?: boolean
      small?: boolean
      hint?: string
      copy?: boolean
      reveal?: boolean
    }
  | { type: 'badge'; text: string; tone?: ExtensionTone; hint?: string }
  // A notice boxed in with what it's about, the same as Kothar's own (Settings' "Restart to apply"): info for news or
  // something under way (accent), warning for something that needs the user (amber), error for something that failed
  // (red). One short sentence; buttons (a primary one at most, such as Sign in or Try again) sit at its end and wrap
  // under it when narrow. busy: work is under way, such as waiting for the browser: three pulsing dots take the tone's
  // dot. since: a live time since this moment (epoch ms) after the words. hint: more on hover, never the same words.
  // A notice whose tone or busy changes rises in again, so moving from one state to the next reads as a glide.
  | { type: 'notice'; tone: 'info' | 'warning' | 'error'; text: string; busy?: boolean; since?: number; hint?: string; buttons?: ExtensionView[] }
  // A live time since this moment (epoch ms), ticked by the UI as ExtensionListItem.since is.
  | { type: 'elapsed'; since: number; tone?: ExtensionTone; mono?: boolean; small?: boolean; hint?: string }
  | {
      type: 'button'
      // With icon, the button's name for screen readers and its tooltip when it has no hint.
      label: string
      action: ExtensionAction
      variant?: 'normal' | 'primary' | 'ghost'
      // Draws the button as this icon alone, a small square ghost button, such as 'refresh' for a Refresh button.
      icon?: ExtensionIconName
      // A toggle, on or off, such as a file's Read tick: screen readers hear it as pressed or not (aria-pressed), and an
      // icon toggle is drawn faint when off and in the accent colour when on. Name it for what a click does.
      pressed?: boolean
      // Draws it as the standard on/off switch, the one Settings uses: pressed is on (absent: off), label its name for
      // screen readers, hint its tooltip, and a click (or Space) sends action, after confirm if given. For an on/off
      // at the end of a row or a section's header, where clicking the row itself does something else (opens its
      // options, folds it): only the switch toggles. icon, variant, pick and popup are ignored.
      switch?: boolean
      disabled?: boolean
      hint?: string
      // Asks first, in Kothar's own dialog: text is the question, body what follows it (such as what's lost), ok the
      // confirming button's label. The action is sent only if the user confirms. danger colours the button red.
      confirm?: { text: string; body?: string; ok?: string; danger?: boolean }
      // Opens the system's picker first, for a folder or a file, with title as its heading. The action is sent with
      // value: the picked path; nothing is sent if the user cancels. The picker exists only in the desktop app: in a
      // browser tab the button is drawn disabled, with "Needs the desktop app" on hover, so offer another way too, such
      // as a form for a typed path.
      pick?: { kind: 'folder' | 'file'; title?: string }
      // Also opens this extension's popup panel (ExtensionPanel.placement 'popup') with this id, after the action is
      // sent, so the popup can draw what the action picked (such as a pop-out of a tab).
      popup?: string
      // The keys of the Actions entry (ExtensionMenuItem.keys) that does the same, such as 'Mod+Shift+F' on an Expand
      // icon button: shown after its name on hover. The entry takes the keys; the button only says what they are, and
      // says nothing when the entry couldn't have them.
      keys?: string
    }
  // url: a web address (opens in the browser), kothar:settings/<page>#<anchor> (a Settings page), or
  // kothar:marketplace/tool or kothar:marketplace/skill (the Marketplace on its MCP servers or Skills list), or
  // kothar:marketplace/skill/<id> (on that skill's pane; on the Skills list if there's no such skill). An id is a
  // skill's as Kothar makes it: lowercase letters, digits and dashes, at most 64. A kothar: link of any other shape is
  // drawn as plain text. A link only opens a page: it never installs, switches or changes anything.
  | { type: 'link'; text: string; url: string }
  // reorder: the user can move the rows: each gets a grip at its start to drag it by (the other rows slide out of the
  // way), and ⌥↑ / ⌥↓ (Alt elsewhere) move the focused row. When a row lands somewhere new, the panel gets this action
  // with value the rows' keys in their new order, top first; save it and draw the list in that order.
  // rename: rows with rename can be renamed in place (ExtensionListItem.rename); Enter sends this action with value
  // { key, text }, text as typed, trimmed ('' when the user cleared it: go back to the row's own label).
  // grouped: drawn as a Settings group, for a list of named switches: thin lines between the rows (inset to the text),
  // one hover wash that spans each whole row, name to switch, and glides between rows, and at most 480 px wide, so a
  // switch never sits far from its name on a wide panel.
  | { type: 'list'; items: ExtensionListItem[]; empty?: string; label?: string; reorder?: string; rename?: string; grouped?: boolean }
  // language 'diff' colours added and removed lines; javascript (js, mjs, cjs), jsx, typescript (ts, mts, cts), tsx,
  // html (htm, svg, xml), css, scss, sass, json, python (py, pyi), go and yaml (yml) get syntax colours in the theme's;
  // others are shown plain. follow: for output that
  // grows, such as a log: shows the last maxLines lines instead of the first, scrolled to the end, and stays at the end
  // as lines arrive unless the user scrolls up. lineNumbers: numbers each line in a gutter. fill: takes the room it's
  // given (a popup's or a dock's main column) instead of at most 480 px. goTo: scrolls its line (from 1) to the middle
  // and marks it, such as the line a file link named; each new key does it once.
  | {
      type: 'code'
      text: string
      language?: string
      maxLines?: number
      follow?: boolean
      lineNumbers?: boolean
      fill?: boolean
      goTo?: { key: string; line: number }
    }
  // Markdown, drawn as Kothar draws replies (GitHub-flavoured: tables, task lists, code blocks with Copy). Raw HTML in it
  // stays text, and links open in the browser.
  | { type: 'markdown'; text: string }
  // A card with a title that folds; open says how it starts.
  | { type: 'card'; title: string; badges?: ExtensionListItem['badges']; open?: boolean; children: ExtensionView[] }
  // A flat part of a narrow panel, with no border of its own: a header row (its title, which wraps onto more lines
  // rather than being cut, and buttons at its end), the badges beside or under it, then the children, with a thin line
  // above the next section.
  // It folds as a card does; open says how it starts. Uses the panel's full width, where cards each take a border and
  // padding.
  // action: the whole section is one button instead, a summary card the user clicks anywhere (or focuses and presses
  // Enter or Space) to send this action, then opens popup if given, as a list row's popup does. It doesn't fold, and a
  // › at the end of its title line says it opens. For a tab that sums up things the user reads in a popup, such as a
  // checkout's changes. Keep its children to text, badges and elapsed times: they're drawn inside the button, without
  // their own hints, and buttons is ignored. Its hint shows on its title alone, such as the whole of a shortened name.
  | {
      type: 'section'
      title: string
      hint?: string
      badges?: ExtensionListItem['badges']
      // Small views at the end of the header row, such as a button or a link.
      buttons?: ExtensionView[]
      // open: how it starts, and, when a redraw changes it, what it becomes (such as after a Collapse all). fold: the
      // user folding or unfolding it sends this action with value { key, open }, so the extension can keep open in step.
      open?: boolean
      fold?: string
      // Scrolls the section's header to the top of the area it scrolls in, such as a file picked from a list above a
      // long run of diffs; each new value does it once. Give the same value again to leave it where the user scrolled.
      goTo?: string
      key?: string
      action?: ExtensionAction
      popup?: string
      children: ExtensionView[]
    }
  // A unified diff (git diff's text), its lines coloured and numbered from its hunk headers, wrapping instead of
  // scrolling sideways. Each file's code gets syntax colours by its name, as a code view's language does, and words a
  // replacing line changed are marked. comment: the user can click a line, or Shift-click a second to take a range, and
  // write a comment; saving sends the action named comment with value { start, end, text } (indexes of the first and
  // last line of text, from 0, as text.split('\n') counts them), or { id, text } for an edit. remove: deleting one sends this
  // action with value: its id. comments are drawn under their end line, by their indexes; one with no start (its lines
  // left the diff) is listed above the diff instead. key: a new key drops a half-written comment. fill: takes the room
  // it's given (a popup's main column). Long runs of unchanged lines fold to one row the user can open, so a diff with
  // plenty of context (git diff -U25) still reads short. open: each line's number opens it in the user's editor,
  // sending the action named open with value { line }: its line number in the new file (a removed line's, where it
  // was); call host.openInEditor from it. Deleting a comment offers Undo, which sends comment with { id, text } of the
  // deleted one: put it back where it was.
  // annotations: problems a checker found in the file (a diff of one file), each drawn under the line its line number
  // names in the new file, its severity as an icon and a word. One inside a folded run is counted on the fold's row;
  // one on a line the diff doesn't show is listed under the diff. N moves to the next one (Shift+N the previous),
  // opening folds on the way; past the last (or before the first) it sends the action named jump with value { by: 1 }
  // (or -1), such as to open the next file with problems. annotationButton: a small button on each annotation that has
  // an id, sending its action with value: that id, such as to make it a comment. viewed: V sends the action named
  // viewed with no value, such as to tick the file off as viewed (or untick it). goTo: scrolls the row of its line (in
  // the new file, from 1; the nearest one the diff shows if it shows not that) to the middle, opening its fold, and
  // marks it; each new key does it once.
  | {
      type: 'diff'
      key: string
      text: string
      comments?: ExtensionDiffComment[]
      comment?: string
      remove?: string
      maxLines?: number
      fill?: boolean
      open?: string
      annotations?: ExtensionDiffAnnotation[]
      annotationButton?: { label: string; action: string; hint?: string }
      jump?: string
      viewed?: string
      goTo?: { key: string; line: number }
    }
  | { type: 'divider' }
  // Text fields the user fills in, such as a note to save. The UI keeps what's typed until submit, which sends the
  // action named submit.action with value { [field name]: text }; cancel sends its action as a button does. value is a
  // field's starting text; rows above 1 make it a multi-line box, where Enter adds a line and ⌘Enter (Ctrl+Enter off a
  // Mac) submits, as Enter does in a one-line field; say so in its hint, such as "⌘Enter saves". A form with a new key (or new starting values) starts
  // over. cancel.confirm asks first, as a button view's confirm does, but only once a field differs from its starting
  // value: with nothing typed, cancel acts at once. Esc on the form asks the same. A field's autofocus puts the cursor in
  // it when the form first shows, such as the question of a form the user just asked for; set it on one field at most.
  // error: a sentence in red above the buttons, and a field's error under that field, such as why the last submit
  // failed. The user's typing is kept. You rarely set them yourself: when the panel's onAction throws for a form's
  // submit, Kothar draws the panel again with the error's message in that form's error (or, if the thrown error has a
  // field property naming one of its fields, under that field) instead of a notice. A field's error
  // hides once the user types in it.
  | {
      type: 'form'
      key?: string
      fields: {
        name: string
        label: string
        value?: string
        placeholder?: string
        rows?: number
        mono?: boolean
        hint?: string
        error?: string
        autofocus?: boolean
      }[]
      submit: { label: string; action: string }
      cancel?: { label: string; action: ExtensionAction; confirm?: { text: string; body?: string; ok?: string; danger?: boolean } }
      error?: string
    }
  // What a panel or list shows when it has nothing: one sentence, quiet. title: a short line above it ("No plan yet").
  // action: the one thing to do about it, drawn as a quiet button under the sentence (any button view: confirm, pick
  // and popup work as on a button).
  | { type: 'empty'; text: string; title?: string; action?: Extract<ExtensionView, { type: 'button' }> }
  // Two columns, for a popup (ExtensionPanel.placement): side is a narrow column on the left, such as a list, and main
  // takes the rest, such as an editor. Each scrolls on its own. When the split is narrow (under about 560 px, a popup
  // in a small window) it shows one at a time: with open true (something is picked), main with a Back button above it;
  // with open false, only the side. Back shows the side again and sends back, if given, such as an action that closes
  // the open note; picking a row in the side shows main again. Without open, a narrow split shows side above main.
  | { type: 'split'; side: ExtensionView; main: ExtensionView; open?: boolean; back?: ExtensionAction }
  // A row of options where one is chosen, for switching what a view shows or filtering it (Preview / Code / Changes,
  // All / This space), never for actions: drawn as a segmented control, the chosen one pressed. Picking another sends
  // the action named action with value: its value. label names the group for screen readers.
  // A number picked on a slider, drawn as a row of its own: label (with hint as a small ⓘ after it) at the left,
  // with under below it (such as where the number comes from), and the slider with the number beside it at the right.
  // steps: the stops it snaps to, ascending (uneven steps give the low end finer stops); every whole number from min to
  // max when left out. Letting go of the thumb, a click on the track or a key (arrows, Page Up/Down, Home/End) sends
  // the action named action with value: the number. warn: amber lines under it for the values that need the user to
  // know a cost (NumberWarning); they follow the thumb as it moves, before anything is sent.
  | {
      type: 'slider'
      label: string
      value: number
      min: number
      max: number
      action: string
      steps?: readonly number[]
      hint?: string
      under?: ExtensionView[]
      warn?: readonly NumberWarning[]
      disabled?: boolean
    }
  | {
      type: 'segmented'
      label: string
      value: string
      action: string
      options: { value: string; label: string; hint?: string; disabled?: boolean }[]
    }
  // How the list under it is ordered: a "Sort by" select of options and, beside it, a button that flips the direction
  // (an arrow; the direction's name, such as "Newest first" or "A to Z", is its hint). Every library popup's side list
  // has one, beside its search box (a row holding a search box and a sort gives the box the room). Picking an option or
  // flipping sends the action named action with value: { by, direction }. A newly picked option starts in its own first
  // direction (Name from A to Z, a date from newest), so the extension sorts and remembers the choice itself
  // (ExtensionHost.storage), and keeps whatever always leads (such as "This space") on top whatever the order.
  | {
      type: 'sort'
      value: string
      direction: 'asc' | 'desc'
      action: string
      // asc and desc: each direction's name for this option, shown on hover. first: the direction it starts in.
      options: { value: string; label: string; asc: string; desc: string; first: 'asc' | 'desc' }[]
    }
  // Where a view is, as a folder path: "All › Research", top first. The last item is where the view is now (read as the
  // current page by screen readers); the others are links that send their action, such as going back up to All. up:
  // the action for one level up, sent by a ← button before the path and, in a popup, by Backspace or ⌘↑ while the
  // keyboard isn't in a text field (⌘↑ then doesn't switch space). Esc always closes the popup, at any level. Leave it
  // out at the top. label names the path for screen readers ("Notes folders").
  | { type: 'breadcrumb'; label: string; items: { label: string; action?: ExtensionAction; hint?: string }[]; up?: ExtensionAction }
  // A search box. As the user types it sends the action named action with value: the text (after a short pause), so the
  // panel can draw what matches. key: a new key starts over at value; otherwise what's typed stays as the panel draws
  // again. submit: Enter sends this action with value: the text, at once (such as opening the best match). ArrowDown
  // moves to the first list below it, and the arrows move along a list. autofocus: in a popup, the box takes the keyboard
  // when the popup opens (unless something else in it, such as an editor's autofocus, took it first); a tab or a dock
  // never takes focus by itself. Esc clears what's typed; in an empty box it's left to the popup.
  // suggest: filters typed as words, as Raycast and Spotlight have them. Typing a word that starts with one's prefix
  // (such as # or in:) opens a small list of its options under the box, those matching what follows first, each with
  // its count; ↑/↓ move, Enter or Tab puts the option in as prefix + value. A word that is a whole prefix + value (picked
  // or typed out) sits in the box as a quiet chip, and Backspace at the start of the text takes the last one off. The
  // text the actions get is the chips and the typed words joined by spaces, so the extension reads one string either
  // way. Values hold no spaces; label is what the list and the chip show (a space's name, say).
  | {
      type: 'search'
      key?: string
      value?: string
      placeholder?: string
      label?: string
      action: string
      submit?: string
      autofocus?: boolean
      suggest?: { prefix: string; options: { value: string; label?: string; count?: number }[] }[]
    }
  // A Markdown editor with live preview, as in Obsidian: the text stays plain Markdown, but outside the line being
  // edited its marks are hidden and it's drawn as it reads (headings, bold, italics, code, quotes, lists, links). It
  // sends the action named change with value: the whole text, a moment after the user stops typing and when the editor
  // loses focus or closes. The action's key says which text it is. key: a new key starts over at text. With the same
  // key, a new text from the extension (say, the file changed on disk) replaces the editor's only while the user has
  // nothing unsent.
  // links: clicking a [[wikilink]] sends this action with value: its target (before any | or #). tags: clicking a
  // #tag sends this action with value: the tag without its #. Without them, they're drawn but don't act.
  | {
      type: 'editor'
      key: string
      text: string
      change: string
      label?: string
      placeholder?: string
      links?: string
      tags?: string
      // Puts the cursor in it when it first shows.
      autofocus?: boolean
      // Names typing [[ offers, such as every note's: the arrows pick one, Enter or Tab puts it in as [[name]].
      completions?: string[]
      // When the text changed elsewhere while the user had unsent typing and they pick "Keep mine", this action is sent
      // first with value: the other text, so the extension can keep it somewhere (say, as a copy) before the editor's
      // text replaces it. Without it, the other text is dropped.
      keep?: string
      // Moves the cursor to the start of a line (numbered from 1) and scrolls it to the top, such as a heading picked in
      // an outline; the editor takes focus. Each new key jumps once; the same key again does nothing.
      jump?: { key: string; line: number }
      // A folder of the extension's own (in host.storage.dir or a chat's chatStorage folder) that pictures in the text
      // are read from: ![alt](attachments/a.png) shows <files>/attachments/a.png. Kothar serves only plain pictures (PNG,
      // JPEG, GIF, WebP) inside the extension's folders, outside the core's own files; anything else stays text.
      files?: string
      // With files: pasting or dropping a picture puts ![](attachments/pasted-<time>.png) in the text at once and sends
      // this action with value { path, mimeType, data }: path relative to files (always attachments/<name>, the name made
      // of letters, digits and dashes), data the picture's bytes in base64. The extension saves it there; until it does,
      // the editor shows its own copy. Pictures over 10 MB are refused.
      paste?: string
      // How wide the text runs, as Obsidian's readable line length: narrow and medium keep it to a centred column of
      // about 560 and 720 px; full (or leaving it out) lets it take the whole width.
      width?: 'narrow' | 'medium' | 'full'
      // The text's size: small, normal or large, about 14, 15 and 17 px (scaled with Settings' text size). Without it,
      // the app's body size.
      size?: 'small' | 'normal' | 'large'
      // The text is one fenced code block (```lang on the first line, ``` on the last), such as a sheet of code: only
      // the code is the user's. The cursor stays between the fences (clicking below the text puts it at the end of the
      // code, Select all takes the code only), and typing can't reach a fence line (Backspace at the code's start does
      // nothing), so what's typed is always in the block. The fences stay in text, and text the extension sends goes
      // in as it is. A text that doesn't open with a fence (one with no language, say) edits as usual.
      fenced?: boolean
    }
  // A page of HTML, such as a chart or a mockup an agent made, drawn in a sandboxed frame. Its scripts run, but in an
  // origin of their own: they can't reach Kothar's window, storage, token or core, open windows or popups, submit forms
  // or navigate Kothar. It loads nothing from the network: scripts and styles only inline, images, fonts and media only
  // as data: or blob: URLs, and no fetch, XHR or WebSocket. web: also lets it load scripts, styles, images, fonts and
  // media from https: URLs (such as a chart library from a CDN); fetch, XHR and WebSockets stay blocked. label names
  // the frame for screen readers. height in pixels; without it the frame takes the room it's given (a popup's main
  // column). errors: each runtime error the page hits (an uncaught error or a rejected promise, with its stack where
  // there is one) is sent as the action named errors with value: the error's text, at most 2000 characters and 20 per
  // page load. The page could send any text this way, so treat it as the page's, not Kothar's. theme: the page draws as
  // part of Kothar: in its light or dark scheme (the page's color-scheme is Kothar's, so use light-dark() for colours
  // of your own: in a browser tab, prefers-color-scheme inside a frame follows the computer instead; and there's no
  // white sheet behind it), with the theme's tokens as --k-* CSS variables (colours, fonts, sizes, radii, shadows, motion, spacing)
  // that follow the user's theme and font live, Kothar's fonts, base styles that make plain HTML look native, and
  // ready-made pieces (k-button variants, k-switch, k-card, k-row, k-badge, k-empty, k-label, k-icon; a React page
  // imports them from 'kothar'). All of it loses to the page's own CSS. Without it a page draws on white, as in a
  // browser. libraries: libraries Kothar ships and
  // serves itself, offline, loaded before the page's own scripts (and allowed by the policy, which stays closed to the
  // network otherwise): see HtmlLibrary. send: the page gets kothar.send(text), its one way to ask for a message in the
  // chat; the text (at most 2000 characters) shows under the frame with Send and Dismiss, and only the user's Send
  // sends it to the extension as the action named send with value: the text. What it does then is the extension's.
  | {
      type: 'html'
      html: string
      label: string
      web?: boolean
      height?: number
      errors?: string
      send?: string
      theme?: boolean
      libraries?: HtmlLibrary[]
    }
  // A file on disk shown as it is, filling the room it's given: today a PDF (.pdf), drawn by the window's own PDF
  // viewer; any other kind says there's no preview. chat: the chat whose places the file is in (its folders, work
  // folder and checkouts, as a file link's): Kothar serves it from there only, and says it's missing otherwise or once
  // it's gone. label names it for screen readers. Nothing is copied: change the file and the view shows the change.
  | { type: 'file'; chat: string; path: string; label: string }
  // Nested ranges along one axis, as rows of cells (an icicle chart), such as a summary tree over a chat's messages:
  // the axis runs from `from` to `to` (left to right), and each row is a list of cells, each spanning [from, to) of it,
  // drawn as wide as its share (cut at the axis' ends). A cell shows its label (such as "#0–31") and, as far as it
  // fits, its text, so put the whole text where a click leads. tone colours a cell as a list row's dot does; without
  // one it's drawn plain. Clicking a cell, or Enter on it, sends the action named action with value: its key. The
  // arrows move between cells: Left and Right along a row, Up and Down to the row above or below, to the cell under the
  // middle of this one. selected: the picked cell's key, drawn outlined; marked: keys drawn highlighted, such as what
  // the picked cell holds. legend: what each tone means, said in a line under the chart (hint: more on hover).
  // ends: what to write under the two ends of the axis ("#0", "#599"). When the chart is under about 420 px wide it's
  // drawn as a list instead: each row's label as a heading, its cells under it with their whole text. range: dragging
  // across two or more cells of a row (pressing on one, letting go on another) sends the action named range with value:
  // "from-to", the stretch of the axis those cells cover, such as to zoom into it; the cells in between are highlighted
  // while dragging. A cell the chart drew after a click, Enter or drag takes the keyboard back if it was lost (the
  // focused cell was replaced): the picked one, else the first.
  | {
      type: 'icicle'
      label: string
      from: number
      to: number
      action: string
      range?: string
      rows: { label: string; cells: ExtensionIcicleCell[] }[]
      selected?: string
      marked?: string[]
      legend?: { tone?: ExtensionTone; label: string; hint?: string }[]
      ends?: [string, string]
    }
  // A message of the panel's chat, quoted: author and time (ISO, shown short) above its text, drawn as Markdown and
  // folded with Show more when long. Clicking the author line scrolls the chat to the message at entry (loading older
  // history first if needed) and flashes it. buttons: small views beside the author line, such as an Unpin button or
  // a copy.
  | { type: 'message'; entry: number; author: string; at: string; text: string; buttons?: ExtensionView[]; hint?: string }
  // A ⋯ button that opens a menu of actions, for the rarer things a view can do (rename, move, delete) so they don't
  // crowd it. label names the button for screen readers and on hover ("More for Project plan"). See ExtensionMenuItem.
  | { type: 'menu'; label: string; items: ExtensionMenuItem[] }
  // The view's Actions: a visible "Actions ⌘K" button that opens a list of these entries. Typing filters them by name,
  // each row shows its keys, ↵ runs the highlighted entry and Esc closes the list. ⌘K opens it while focus is in its
  // panel (the first actions view there, if there's more than one). It holds everything except the view's one main
  // action (packages/ui/DESIGN.md, principle 1). Put danger entries last, under a divider. label: what screen readers
  // call the list, such as "Actions for Plan.md"; the button itself reads Actions.
  | { type: 'actions'; label?: string; items: ExtensionMenuItem[] }
  // A button that copies text, such as a file's contents, to the clipboard.
  | { type: 'copy'; text: string; label: string; hint?: string }
  // A button that saves text as a file through the browser's download (a save dialog in the desktop app). mimeType
  // defaults to text/plain.
  | { type: 'download'; text: string; filename: string; label: string; mimeType?: string; hint?: string }
  // Controls for one of the extension's spaceSettings in the panel's space (a subagent's panel shows its space's): a
  // switch for a boolean setting, a picker for a select. The UI saves a change itself (no onAction) and the panel draws
  // again. label defaults to the setting's. value and options are filled in by the core from the space's saved values
  // and the setting; an extension leaves them out.
  | { type: 'switch'; setting: string; label?: string; hint?: string; disabled?: boolean; value?: boolean }
  | {
      type: 'picker'
      setting: string
      label?: string
      hint?: string
      disabled?: boolean
      value?: string | number
      options?: { value: string | number; label: string }[]
    }

// A cell of an icicle view: the part [from, to) of the axis it spans, a short label, and text shown as far as it fits.
// hint: more on hover, only for explanations.
export type ExtensionIcicleCell = { key: string; from: number; to: number; label: string; text?: string; tone?: ExtensionTone; hint?: string }

// A comment on lines of a diff view. start and end index the diff's lines (from 0); without start, the lines it was on
// aren't in the diff any more, and label says where it was ("a.txt, line 4").
export type ExtensionDiffComment = { id: string; text: string; start?: number; end?: number; label?: string }

// A problem on a line of a diff's file: line (and column) in the new file, from 1; source: the tool that found it, such
// as ESLint; rule: its rule or code.
export type ExtensionDiffAnnotation = {
  line: number
  column?: number
  severity: 'error' | 'warning' | 'info'
  message: string
  source: string
  rule?: string
  id?: string
}

// Libraries an html view's page can load from Kothar, offline:
// - react: React 19 and ReactDOM. The page puts its component in <script type="text/jsx"> (JSX and TypeScript work;
//   only react, react-dom, Kothar's add-ons and 'kothar', the page kit's components for a themed page, can be
//   imported) and its default export is drawn into #root.
// - mermaid: every element with class "mermaid" is drawn as a Mermaid diagram, in the frame's scheme, with Mermaid's
//   strict security.
// - tailwind: Tailwind CSS's browser build styles the page's utility classes. On a themed page Kothar's tokens are its
//   theme too (bg-panel, text-muted, rounded-kothar, shadow-raised…).
export type HtmlLibrary = 'react' | 'mermaid' | 'tailwind'

// Kothar's own icons, drawn by Kothar in its own style (16px line icons that take the text's colour). Any of them
// works on every icon field: a panel, a composer mode, a message action, a list row's button, a header action.
export type BuiltinIcon =
  | 'sliders'
  | 'book'
  | 'pulse'
  | 'checklist'
  | 'diff'
  | 'layers'
  | 'search'
  | 'terminal'
  | 'plug'
  | 'pin'
  | 'bookmark'
  | 'note'
  | 'globe'
  | 'sparkle'
  | 'bolt'
  | 'folder'
  | 'file'
  | 'chat'
  | 'clock'
  | 'star'
  | 'gauge'
  | 'tree'
  | 'brain'
  | 'refresh'
  | 'check'
  | 'collapse'
  | 'expand'
  | 'eye'
  | 'grip'
  | 'pencil'
  // Two arrows pointing out to opposite corners, for Expand (show something at full size).
  | 'maximize'
  // An arrow leaving a box, for opening something outside Kothar, such as Open in browser.
  | 'external'

// The older name for BuiltinIcon, from when only panels had this list; it stays so extensions keep compiling.
export type PanelIcon = BuiltinIcon

// What an icon field takes: one of Kothar's (BuiltinIcon), or the name of one of the extension's own (Extension.icons).
// An own icon wins over a built-in of the same name, in its own extension only, so a later Kothar adding a name never
// changes an extension's icon. A name that's neither is dropped: a panel's tab shows its title's first letter instead,
// and a composer mode or message action fails to load, naming the icon.
export type ExtensionIconName = BuiltinIcon | (string & {})

// A tab in the right sidebar, a popup over the chat, a dock beside it, or a button in the chat's header.
export type ExtensionPanel = {
  id: string
  // The heading of a popup or dock that has no tab or launcher, such as 'Branches'. A tab, a
  // dock shown as a tab and a launcher are always called by the extension's name (Extension.name), so the sidebar
  // and Settings → Extensions never disagree; there a title is ignored. Without one, the extension's name.
  title?: string
  // The tab's icon in the right sidebar, whose tabs are icons with their name on hover. Without one (or with a name
  // Kothar doesn't know), the tab shows the name's first letter.
  icon?: ExtensionIconName
  // 'tab' (the default): a tab in the right sidebar. 'popup': a large window over the chat, for work that wants room,
  // such as notes; Esc closes it. 'dock': a column beside the chat, for something to look at while the chat goes on,
  // such as an artifact: the user resizes it by its edge, widens it to fill the chat pane, and closes it; it takes no
  // focus when it opens. One dock panel shows at a time, kept per chat. Only one right-hand column shows: while a dock
  // is open the right sidebar hides, and the sidebar's toggle swaps the two. Whichever, it belongs to the chat that's
  // open, and draws for it.
  //
  // A tab is a menu, not a reading pane: it's narrow, beside the chat. Keep it to short things (switches, short lists,
  // status). Anything long, such as a diff, a report, a document or a log, gets one line in the tab (an
  // ExtensionListItem with a short detail) that opens it in a popup panel (ExtensionListItem.popup).
  //
  // 'header': an icon-only button in the chat's header (icon, with the title as its name on hover) that opens the
  // panel in a small popover under it, for a short list about the chat, such as its bookmarks. It draws each time it
  // opens; a list item's message (ExtensionListItem.message) jumps there and closes it. No tab, launcher or keys of its
  // own, and host.showPanel and closePanel leave it alone.
  placement?: 'tab' | 'popup' | 'dock' | 'header'
  // A popup only: 'full' opens it filling the window but for a narrow margin, for one thing to use at full size, such
  // as an artifact's page. It has no resize corner or Fill the window button, and Esc closes it (Esc pressed inside a
  // page frame too, unless the page used it).
  size?: 'full'
  // Keys that open the panel (a popup) or show its tab, out of the box, such as 'Mod+Shift+N' (Mod is ⌘ on macOS,
  // Ctrl elsewhere). The user can change them in Settings → Shortcuts. Keys some other shortcut already has are left
  // off; pick ones that are free.
  shortcut?: string
  // Also show a launcher for this panel in the left sidebar; the panel is always a tab in the right panel. The user
  // picks where launchers sit (Settings → Appearance), at the top of the sidebar by default.
  launcher?: boolean
  // A dock only: false keeps it out of the right sidebar's tabs, so it shows only when something opens it (host.showPanel,
  // a note or a card's button). For a document view, such as a report, that would only crowd the sidebar.
  tab?: boolean
  // Whether the chat gets this tab. Without it, every chat does.
  shown?(chat: ChatDetail, context: ExtensionContext): boolean
  // A tab only: true while it has nothing in it yet, such as a chat with no plan. Its icon then stays out of the
  // sidebars' tabs, and comes in once this says false. The tab still opens from ⌘P, its shortcut and host.showPanel, and
  // keeps its place while it's open, so render should still say how to fill it. Asked when shown is, so keep it quick.
  empty?(chat: ChatDetail, context: ExtensionContext): boolean
  render(chat: ChatDetail, context: ExtensionContext): ExtensionView | Promise<ExtensionView>
  onAction?(action: ExtensionAction, chat: ChatDetail, context: ExtensionContext): void | Promise<void>
  // A popup or dock only: the user opened it from its launcher or its keys, so it should start where a fresh look
  // starts, such as its list, not the item read last. Called before it draws. Not called when the extension opens it
  // (host.showPanel), nor for a button's or a row's popup, whose action came first and picked what it shows.
  onOpen?(chat: ChatDetail, context: ExtensionContext): void | Promise<void>
}

// A file the user opened from a chat: its absolute path, inside the chat's folders, checkouts or work folder, and the
// line and column a message gave with it (path:42:7), from 1.
export type ExtensionFileSpot = { path: string; line?: number; col?: number }

// Shows the files a chat's messages link to (paths an agent or the user wrote, which Kothar found in the chat's
// folders) in one of the extension's popup panels, such as the file's diff in Changes, instead of the user's editor.
// The first extension that's on for the chat with one, and whose shown and panel's shown say yes, takes a link's plain
// click; the link's menu still offers the editor. Without one, a click opens the editor.
export type ExtensionFileOpener = {
  // What a click on a link does, for its hint and menu, such as 'Open in Changes'.
  label: string
  // The popup panel (placement 'popup') the file shows in.
  panel: string
  // Whether this chat's links open here. Without it, every chat's do. Asked with the chat's panels, so keep it quick.
  shown?(chat: ChatDetail, context: ExtensionContext): boolean
  // Sets what the panel shows for the file (at its line), before the popup opens or, if it's open, draws again. Return
  // false to leave this file to the user's editor, such as one outside any repo; an error does the same and shows.
  open(file: ExtensionFileSpot, chat: ChatDetail, context: ExtensionContext): boolean | Promise<boolean>
}

// Part of the extension's page in Settings, drawn below its settings:a readout or actions that aren't settings, such
// as how much disk its files take and a button to delete them. Built of the same views as a panel (no switches or
// pickers: those are for space settings). Unlike settings, it's shown while the extension is off too, for a built-in
// extension. render is called whenever the page opens, a setting changes, after an action, and on host.refresh()
// without a chat; keep it quick and synchronous.
// advanced: drawn in the page's folded More section, for a readout few people need, such as where files are kept.
export type ExtensionSettingsView = {
  advanced?: boolean
  render(context: ExtensionContext): ExtensionView
  onAction?(action: ExtensionAction, context: ExtensionContext): void | Promise<void>
}

// The Marketplace tabs an extension can fill (ExtensionMarketSection): 'tool' for Tools, 'skill' for Skills.
export type ExtensionMarketKind = 'tool' | 'skill'

// An entry of this kind in the Marketplace's own catalog (kothar-marketplace's catalog.json), handed to items() so the
// extension can offer it: repo is the author's GitHub repo; path a folder in it (a skill); server what to add (a tool).
// A tool's server comes from the server.json in its repo's latest release, checked by Kothar field by field and handed
// over in the shape of the MCP servers extension's own catalog (transport, command, args, env, folders or url; auth;
// version; docs); a tool whose server.json fails the check isn't handed over. Otherwise Kothar checks only id, name,
// author, description and repo. While the Marketplace's switch
// is off there are none, but the tab still opens: list what's built in and what the user has.
export type ExtensionMarketListing = {
  id: string
  name: string
  author: string
  description: string
  repo: string
  path?: string
  server?: Record<string, unknown>
}

// One row in the extension's Marketplace tab. installed: the user has it (a tool added, a skill in the library); the
// Installed filter shows these, and Uninstall shows for them while the section has uninstall. badge: a short word
// beside the name, such as "Community" or "Off". off: installed but switched off; for a skill, the composer's / picker
// leaves it out. error: the user has it but it can't be used (a skill whose SKILL.md doesn't parse), and why; the row
// shows the reason in place of its description, the pane shows it above the extension's view, and the / picker
// leaves it out. removable: false for one the user has that the extension doesn't own, so can't remove (a skill read
// from a folder the user linked); its pane shows no Uninstall, and the extension's view offers what it can do instead.
// Keep badge for what's unusual about a row (Community, Off, Invalid); a word every row would carry is noise.
// install: the pane's action that installs this row (a button's or a form's action name), and what the row can use once
// installed as short tags (1–3 words each, such as "Network" or "Runs npx"; a hint is the tag's tooltip). Before sending
// that action the Marketplace asks its one install confirmation, the same for every kind of item: name, kind, publisher
// and those tags, with Install and Cancel. Cancel sends nothing. One string is still read, as a line of text.
export type ExtensionMarketItem = {
  id: string
  name: string
  description?: string
  author?: string
  installed?: boolean
  off?: boolean
  error?: string
  removable?: false
  badge?: { text: string; tone?: ExtensionTone }
  install?: { action: string; uses?: string | (string | ExtensionTag)[] }
}

// One short tag (1–3 words) and, as its tooltip, the longer words.
export type ExtensionTag = { label: string; hint?: string }

// A tab of the Marketplace that this extension fills, beside Extensions and Themes: what it lists, and the picked row's
// pane, drawn of the same views as a panel. The pane does the installing (a button, a form, a preview to read first),
// through onAction; uninstall backs the Marketplace's own Uninstall button, which asks first. items and render are
// asked while the extension is on, when the Marketplace opens, after an action, and on host.refresh() without a chat;
// keep items quick and synchronous. While the extension is off, its tab says so and offers to turn it on.
export type ExtensionMarketSection = {
  kind: ExtensionMarketKind
  items(listed: ExtensionMarketListing[], context: ExtensionContext): ExtensionMarketItem[]
  render(item: string, context: ExtensionContext): ExtensionView | Promise<ExtensionView>
  onAction?(action: ExtensionAction, item: string, context: ExtensionContext): void | Promise<void>
  uninstall?(item: string, context: ExtensionContext): void | Promise<void>
  // What the tab says when items is empty, such as where else to add some.
  empty?: string
  // A primary button at the top of the tab's list, such as "Add skill", for adding one that isn't listed (writing one,
  // importing one). Pressing it shows render(item) in the pane, with its actions sent to onAction with that item, as
  // for a row; item must not be any row's id. When an action there adds a row the user has (installed), the
  // Marketplace picks that row, so the user sees what they added.
  add?: { label: string; item: string; hint?: string }
  // One short line above the tab's list, read with items(), such as "3 servers to import from Claude Code". action is
  // the label of a link after it that opens add's pane. Undefined when there's nothing to say.
  offer?(context: ExtensionContext): { text: string; action?: string } | undefined
}

// An action for the open chat, in the command palette (⌘K).
export type ExtensionCommand = {
  id: string
  label: string
  hint?: string
  shown?(chat: ChatDetail, context: ExtensionContext): boolean
  run(chat: ChatDetail, context: ExtensionContext): void | Promise<void>
}

// One short line about what the extension does for a chat, such as "Rolling summary · 32 older messages summarized".
// hint shows on hover. Not shown anywhere since the Context tab went: kept so extensions that return one still load.
export type ExtensionStatusLine = { text: string; tone?: ExtensionTone; hint?: string }

// Text an extension sends to agents that the user can read and change: in Settings, on the extension's page (Prompts),
// and in the Inspector, where it shows labelled in what each turn was sent. Read it with host.prompt(id), which gives
// the user's edit or else text, and send that, such as from instructions(). The user can reset an edit to text; when
// text changes in an update, an edit made before it is marked "Updated default".
// - id: lowercase letters, digits and dashes, unique in the extension.
// - label: what it's for, such as "When to make artifacts".
// - where: 'instructions' for text that goes in the session's instructions (from instructions() or memory.instructions);
//   'message' for text put with the user's message, such as a memory's view header; 'background' for text the
//   extension sends a model it calls on its own (host.complete, a quiet subagent's prompt), outside the chat's turn.
// Each agent tool's description is a prompt too, without declaring it: id tool:<name>. Agents are sent the user's edit.
// setting: the key of one of the extension's settings this prompt belongs to, such as the switch that turns its
// background call on. Settings draws the prompt right under that setting (under a boolean, only while it's on) instead of
// with the others under More → Prompts.
export type ExtensionPrompt = {
  id: string
  label: string
  text: string
  where: 'instructions' | 'message' | 'background'
  description?: string
  setting?: string
}

// What a turn was sent, in order, as Kothar handed it to the engine (Extension.onTurnSent). Joining the instructions
// sections with a blank line gives the session's instructions exactly, and the prompt sections the prompt.
// source: you (the user's message), core (Kothar's own rules), context (the chat's context items and setup), extension
// (an extension's text: extension is its id), tools (a tool the session is offered, with its owner), turn (how the turn
// runs: engine, model, read only, sandbox), engine (what the engine adds itself, which Kothar can't see: text says so).
export type SentSource = 'you' | 'core' | 'context' | 'extension' | 'tools' | 'turn' | 'engine'
export type SentSection = {
  source: SentSource
  // 'instructions', 'prompt' (the message the engine gets), or 'other' (tools, how the turn runs, the engine's own)
  part: 'instructions' | 'prompt' | 'other'
  label: string
  text: string
  extension?: string
  // The extension's name, as Settings shows it.
  extensionName?: string
  // The extension's prompts in it, with whether the user edited each; editable: the user can change it in Settings.
  prompts?: { id: string; label: string; edited: boolean }[]
  editable?: boolean
  // For Kothar's own text the user can change (the subagents' instructions): the Settings page that changes it, with an
  // #anchor, as a kothar:settings/<settings> link opens it.
  settings?: string
}
// kind 'turn': a turn's session opened with these sections. 'steer': a message entered the running turn (turn is the
// id of the turn it entered), with one section.
export type SentTurn = {
  id: string
  kind: 'turn' | 'steer'
  turn: string
  chat: ChatSummary
  at: string
  engine: string
  model?: string
  account?: string
  continued: boolean
  sections: SentSection[]
}

// Hooks run in the core. A hook that throws or rejects shows its error and doesn't stop the chat; the core doesn't wait
// for async hooks except onPermissionRequested.
export type Extension = {
  id: string
  name: string
  description: string
  // One short plain line (about 50 characters) for its row in Settings → Extensions, such as "Agree on a plan before
  // the agent builds". Without it, the row shows the description's first part (up to its first full stop, colon or
  // semicolon). The whole description is on its Settings page.
  summary?: string
  enabledByDefault: boolean
  // A page that explains it, such as its wiki page or README: an https:// address. Its Settings page shows a Docs ↗
  // link to it beside its kind, opened in the browser. Anything but an http(s) address is ignored.
  docs?: string
  // Part of Kothar rather than an add-on (Home, Skills, Plan, Usage limits, MCP servers, Processes, Reconnect): always
  // on, with no switch. Settings → Extensions lists it first, under Part of Kothar, with no switch; one with nothing to
  // set (Home) isn't listed. A saved "off" is ignored, and dropped once its settings have migrated (migrateSettings can
  // still read it, as Usage limits does). Built-in extensions only: a community extension's is ignored, as those always
  // start off.
  alwaysOn?: boolean
  settings?: ExtensionSetting[]
  // Icons of the extension's own, by name, for any of its icon fields (ExtensionIconName), like Obsidian's addIcon:
  // { 'rocket': '<svg viewBox="0 0 16 16" ...>...</svg>' }. Each is SVG markup: it starts with <svg, ends with </svg>,
  // has a viewBox, and is at most 16 KB. A name is lowercase letters, digits and dashes. Kothar draws it as a shape
  // filled with the text's colour, whatever colours the SVG has (its outline, as a mask), so it matches light, dark and
  // Glass and turns accent where Kothar's own do; it's sized to fit beside them. Nothing in it runs. Kothar checks
  // only that it's SVG: make it look like Kothar's own, thin 1.4px lines, round ends, on a 16 × 16 grid, nothing
  // filled, as Obsidian asks plugins to match Lucide. A bad one stops the extension loading, naming it.
  icons?: Record<string, string>
  // Other extensions, by id, this one works with when they're there: features of its own turn on while they're on
  // (check with host.extensionEnabled) and it's told when they switch (onDependencyChanged). It runs without them.
  // A capability name (Extension.provides) works too: it's told when an extension starts or stops providing it.
  optionalDependencies?: string[]
  // Capability names this extension shares an API under with host.provide, such as 'research'. Others get it with
  // host.use, whichever extension provides it.
  provides?: string[]
  // What engines' own built-in tools this extension stands in for (ToolCapability), such as 'background-shell' for
  // Processes. While it's on for a chat, every engine's tools for those are off in that chat's sessions, unless the
  // user turned one back on in Settings → Engines → Tools.
  replaces?: ToolCapability[]
  // Files and folders of its own storage (host.storage.dir) that no agent may read, by name relative to it ('.' for all
  // of it): keys or codes only the extension, and programs Kothar doesn't sandbox (a browser), should see, such as a
  // pairing code. Kothar keeps them from every sandboxed agent, the engine's own reads and its commands alike, whether
  // a built-in extension is on or off (a community extension's while it's on). A name that leaves the folder is
  // ignored. Agents allowed everything (Allow all, or edits anywhere) run unsandboxed and can still read them, as they
  // can the rest of the computer.
  keepFromAgents?: string[]
  // Other extensions, by id, this one can't run without. It can't be turned on while one is off (Settings says which
  // to turn on first), and turning one off stops it too (its own switch stays on, and it starts again when they're all
  // back on). Keep to optionalDependencies unless the extension is of no use at all without the other.
  requires?: string[]
  // One of its optionalDependencies or requires, or an extension a setting of its requires, was turned on or off, or
  // a capability in its optionalDependencies gained or lost its provider (id: the capability, enabled: host.use finds
  // it now), as
  // the user (or the community extensions switch) did it. Called after that extension has started or stopped, and only
  // while this one runs: an extension stopped because a required one went off hears onStop instead.
  onDependencyChanged?(change: { id: string; enabled: boolean }, context: ExtensionContext): void | Promise<void>
  // Text it sends agents that the user may edit (see ExtensionPrompt).
  prompts?: ExtensionPrompt[]
  // Settings kept per space instead of once for all of Kothar, of the same kinds. Each space starts at the defaults;
  // a subagent uses its space's. Read them with host.spaceValues, change them with host.setSpaceValue or with a switch or
  // picker in a panel. They're saved in the space's chat.json, so they go when the space is deleted.
  spaceSettings?: ExtensionSetting[]
  // The version of the extension's saved settings, 1 or more; leave it out until they first need migrating. When
  // the main folder holds an older version (none saved counts as 0), migrateSettings runs once at load, before the extension is
  // used: on the global values ({} when none are saved) and on each space's, as saved (no defaults filled in). What it
  // returns replaces them and the new version is saved. If it throws, the error shows, nothing is saved, and it runs
  // again next launch. A new install starts at settingsVersion, so it never migrates: to change a default for new
  // installs only, change default, raise settingsVersion, and have migrateSettings write the old default where none is
  // saved.
  settingsView?: ExtensionSettingsView
  // Its tab in the Marketplace (ExtensionMarketSection), such as MCP servers' Tools.
  marketplace?: ExtensionMarketSection
  settingsVersion?: number
  migrateSettings?(saved: Record<string, unknown>, from: number, where: { spaceId?: string }): Record<string, unknown>
  // One-off upgrades of the user's data that a new version of the extension offers (ExtensionUpgrade), such as sorting
  // an old list into a new layout. Nothing runs on its own: while one is waiting, the extension's sidebar tab and its
  // Settings page offer it ("Update available: …", Update, Not now), and it runs once when the user clicks Update.
  upgrades?: ExtensionUpgrade[]
  // One of the extension's global settings changed in Settings, while it's on (and, with an onStart, once that has
  // run: until then onStart reads the values itself). context.values has the new values.
  onSettingsChanged?(changed: { key: string; value: unknown; previous: unknown }, context: ExtensionContext): void | Promise<void>
  chats?: ExtensionChat[]
  tools?: ExtensionTool[]
  // More tools, made for each chat as its session lists them (each turn's session asks once, as it starts), such as
  // tools relayed from another MCP server. Keep it quick and synchronous; an error shows and offers none. offered still
  // counts. host.callTool reaches them too. listing: Kothar is only counting the tools (Settings → Tools and context),
  // no session is starting, so start nothing (no server, no download) just to list them.
  toolsFor?(caller: ChatSummary, context: ExtensionContext, options?: { listing?: boolean }): ExtensionTool[]
  // While listing (above): what toolsFor will add tools from once it has them, but hasn't listed yet, such as an MCP
  // server that hasn't started. Settings shows each name as "not counted yet".
  toolsPending?(caller: ChatSummary, context: ExtensionContext): string[]
  mcpServers?(session: ExtensionSession): McpServer[]
  // Text for every session's instructions, after where the chat may write and before its memory. Return nothing to add
  // none. Extensions are joined in load order.
  instructions?(session: ExtensionInstructionsFor, context: ExtensionContext): string | undefined
  // Blocks kept in front of every session of the chat among its context items (ExtensionContextInstruction), such as
  // rules pinned in the chat, each placed and counted as it says. Return nothing, or no blocks, to add none.
  // Extensions' blocks go in load order, each extension's in the order it returns them. Keep it quick and synchronous.
  contextInstructions?(session: ExtensionInstructionsFor, context: ExtensionContext): ExtensionContextInstruction[] | undefined
  setup?: ExtensionSetup
  // What it still needs from the user before it does anything, while it's on, such as "Needs the Chrome extension":
  // shown inline under its row in Settings → Extensions and on its page. Return nothing once it works. Keep it quick
  // and synchronous, and call host.refresh() when the answer changes.
  needs?(context: ExtensionContext): string | undefined
  panels?: ExtensionPanel[]
  // Opens files linked from a chat in one of its popup panels (see ExtensionFileOpener).
  fileOpener?: ExtensionFileOpener
  commands?: ExtensionCommand[]
  // Its line about the chat (ExtensionStatusLine), or nothing for none; not shown at the moment. Asked whenever the chat's commands
  // are, so call host.refresh(chatId) when it changes. Keep it quick and synchronous.
  statusLine?(chat: ChatDetail, context: ExtensionContext): ExtensionStatusLine | undefined
  messageActions?: ExtensionMessageAction[]
  // Folded rows under messages, drawn only when opened (see ExtensionMessageDetail).
  messageDetails?: ExtensionMessageDetail[]
  // Live cards in the transcript, put there with host.note (see ExtensionNoteView).
  noteViews?: ExtensionNoteView[]
  composerToggles?: ExtensionComposerToggle[]
  // Model lists of its own in Settings → Models (see ExtensionModelRole), shown while it's on. A role with no models
  // in its list runs on the Chat list.
  modelRoles?: ExtensionModelRole[]
  memory?: ExtensionMemory
  // Import from your setup: the user picked these from another app's setup (Claude Code, Codex, …) in one click. An
  // extension takes what's its own (the MCP servers extension the servers, Skills the folders) and says what it did,
  // one short line each, for the import's summary. Only called while the extension is on.
  importSetup?(picked: SetupImport, context: ExtensionContext): SetupImportResult | Promise<SetupImportResult>
  // Import from your setup, before the user picks: what it finds in an app that isn't an engine (see SetupFound), or
  // nothing. Read-only and quick; asked each time the dialog opens, only while the extension is on.
  findSetup?(context: ExtensionContext): SetupFound | undefined | Promise<SetupFound | undefined>
  // Kothar is ready for model calls (engines detected, a work folder chosen), or the extension was turned on after
  // that. For background work, such as summarizing chats.
  onStart?(context: ExtensionContext): void | Promise<void>
  // The extension was turned off or updated, or Kothar is quitting: stop everything it has going, such as timers,
  // servers, watchers and programs. Kothar waits for what it returns, for up to 5 seconds, then stops what it started with host.spawn.
  // Called with or without an onStart, but not for one whose onStart hasn't run yet.
  onStop?(context: ExtensionContext): void | Promise<void>
  // Lets an update of this extension take its place while Kothar runs, instead of when it restarts. Having it promises
  // that once onStop has ended nothing of this extension goes on: no timer, watcher, server, program or open file. An
  // extension whose manifest lists none of 'network', 'files' and 'run' can be updated without it. It's called while an
  // update waits, about once a second, so keep it quick and synchronous. Return undefined when it's fine to stop now, or
  // what it's in the middle of, in words that finish "Updates when …": "the episode is ready". What Kothar sees itself
  // needn't be said: a tool, hook or host call still running, a question to the user, a held chat (host.wait), the setup's
  // download, an upgrade, unsent text in a form or editor, an open popup. Older Kothars ignore it.
  busy?(context: ExtensionContext): string | undefined
  onChatCreated?(chat: ChatDetail, context: ExtensionContext): void | Promise<void>
  // The chat is gone from the core by now; its log and folder too.
  onChatRemoved?(chat: ChatDetail, context: ExtensionContext): void | Promise<void>
  // Not called after Kothar 0.6.3, the last that could archive a space. Still here for extensions that declare it.
  onChatArchived?(chat: ChatDetail, archived: boolean, context: ExtensionContext): void | Promise<void>
  // The user deleted messages from the chat, or cut it back to edit or undo one (MessagesRemoved). Whatever the
  // extension kept that quotes them (summaries, copies of prompts) should go, since users delete what they pasted by
  // mistake, such as a secret.
  onMessagesRemoved?(removed: MessagesRemoved, context: ExtensionContext): void | Promise<void>
  // A space was deleted (after onChatRemoved for each of its chats): its work folder and checkouts as they were. Kothar
  // removes the work folder and the checkouts itself, since it made them; this is for an extension's own records of
  // them, such as cached pull requests of a checkout.
  onSpaceRemoved?(space: SpaceDetail, context: ExtensionContext): void | Promise<void>
  onStatusChanged?(chat: ChatDetail, status: ChatStatus, context: ExtensionContext): void | Promise<void>
  // The message is logged and the chat runs. Return a promise to look at the files as they are before the agent changes
  // any: its session starts once every extension's has settled, or after half a second, whichever is first. So do that
  // first, keep it quick, and don't count on it: past the limit the agent works while you still look. A turn's first
  // worktree may still be on its way. Return nothing and the turn doesn't wait.
  onTurnStarted?(turn: TurnStart, context: ExtensionContext): void | Promise<void>
  onTurnCompleted?(turn: TurnSummary, context: ExtensionContext): void | Promise<void>
  // Each message runs its own engine session, so this follows every turn; error is set if the engine quit early.
  onSessionEnded?(ended: { chat: ChatDetail; error?: string }, context: ExtensionContext): void | Promise<void>
  // Every common event as it arrives, deltas included. Read-only, so keep it quick.
  onEvent?(chat: ChatDetail, event: EngineEvent, context: ExtensionContext): void
  // What a turn's session was sent, as it opens, and each message steered into it (SentTurn). Called only when some
  // extension that's on watches it, so the core builds nothing otherwise.
  onTurnSent?(sent: SentTurn, context: ExtensionContext): void
  // Something Kothar or an extension did on its own (ActivityEvent), as it happens. Like onTurnSent, called only when
  // some extension that's on watches, so the core builds nothing otherwise.
  onActivity?(event: ActivityEvent, context: ExtensionContext): void
  // Usage an engine reported, as Kothar saves it: each turn's (turn.usage) and each host.complete call's, whichever
  // extension made it. With host.usage for totals, enough for a budget: interrupt a chat, or tell the user, past a
  // limit. Keep it quick.
  onUsage?(report: UsageReport, context: ExtensionContext): void
  // A policy for permission requests the core would otherwise ask the user about, or would allow on its own. Return a
  // verdict to answer it, or nothing to leave it. Extensions are asked in load order; the first verdict wins. The
  // core's own denials (edits outside the work folder in a sandbox) always stand.
  onPermissionRequested?(
    request: PermissionRequest,
    chat: ChatDetail,
    context: ExtensionContext,
  ): PermissionVerdict | undefined | Promise<PermissionVerdict | undefined>
  // How the chat's next turn runs (TurnOptions), asked as each turn starts, continuations included, before its
  // session opens: read only, and on which model list. Return nothing to leave the turn as it is. Every extension
  // that's on for the chat is asked: the turn is read only if any says so (the first one's reason is used), and runs on
  // the first role given. Keep it quick and synchronous; one that throws shows its error and counts as nothing.
  turnOptions?(chat: ChatDetail, context: ExtensionContext): TurnOptions | undefined
  // Rewrites a message on its way to the engine. The log and the user keep the original. Extensions chain in load
  // order.
  transformMessage?(text: string, chat: ChatDetail, context: ExtensionContext): string
  // Rewrites a finished reply before it's logged, shown and remembered. Streaming shows the engine's own text until
  // the reply finishes. Extensions chain in load order.
  transformOutput?(text: string, chat: ChatDetail, context: ExtensionContext): string
  // A turn ran into its account's usage limit. The core stops the turn first, so the chat is idle here.
  onLimitReached?(limit: LimitReached, context: ExtensionContext): void
  // Whether onLimitReached acts now, asked at each limit. False leaves the limit to the engine (which may wait it out)
  // as if the extension had no onLimitReached: the core doesn't stop the turn for it. Without it, an extension with
  // onLimitReached always does. For one that's always on but reacts only once a setting asks it to.
  watchesLimits?(context: ExtensionContext): boolean
  // The user answered this extension's wait on the chat (host.wait). The wait stays until the extension ends it.
  onWaitAction?(chat: ChatDetail, answer: ExtensionWaitAnswer, context: ExtensionContext): void | Promise<void>
  // This extension's rows in the space's Processes tab, now. Called whenever the tab draws.
  processes?(spaceId: string, context: ExtensionContext): ExtensionProcessRow[]
  onProcessAction?(spaceId: string, key: string, action: string, context: ExtensionContext): void | Promise<void>
  // Another extension's rows in the space changed (host.processesChanged): an extension that draws them draws again.
  onProcessesChanged?(spaceId: string, context: ExtensionContext): void
}

// Where an upgrade runs: once for all of Kothar ({}), or in one space ({ spaceId }) for an upgrade with per: 'space'.
export type ExtensionUpgradeWhere = { spaceId?: string }

// One one-off upgrade (Extension.upgrades), offered to the user until it has run. Kothar records each version done, in
// the extension's folder (once for Kothar) or in each space's folder (per space), so it runs once per place, in version
// order, and never again. Nothing runs until the user clicks Update, in the notice at the top of the extension's sidebar
// tab or on its Settings page; Not now hides the tab's notice for that version, and Settings keeps Update until it's done.
// Spaces made after a version shipped start with it done. A run that throws is tried again a little later (twice), then
// shows its error with Try again; the places it finished stay done. Kothar works as usual meanwhile.
export type ExtensionUpgrade = {
  // 1 or more, rising with each upgrade the extension adds. Never reuse or reorder one.
  version: number
  // What it will do, a few words in the imperative: "Sort Learned rules into topics". Offered as "Update available: …".
  title: string
  // What it did, once done: "Learned rules sorted into topics". Shown as "Updated: …".
  done: string
  // 'space': run in each space (and Home), with where.spaceId. Left out: once for all of Kothar.
  per?: 'space'
  // Whether there is anything to do in this place. Quick, synchronous and read-only: no model calls. Left out, every
  // place counts. A place with nothing to do is still marked done when the user clicks Update.
  pending?(where: ExtensionUpgradeWhere, context: ExtensionContext): boolean
  // Does it, once. Keep a backup of anything it changes, so undo can put it back. Return { changed: false } when it
  // found nothing to change; nothing (or { changed: true }) counts as changed. Model calls (host.complete) are fine:
  // the user asked for this. progress, for a long one: a short line such as "2 of 5 topics".
  run(where: ExtensionUpgradeWhere, context: ExtensionContext, progress: (text: string) => void): ExtensionUpgradeResult | void | Promise<ExtensionUpgradeResult | void>
  // Puts back what run changed in this place, from its backup. With it, "Updated: …" offers Undo until dismissed.
  undo?(where: ExtensionUpgradeWhere, context: ExtensionContext): void | Promise<void>
}

export type ExtensionUpgradeResult = { changed: boolean }

// A community extension ships as two assets of a GitHub release in its own repo: manifest.json, which is this, and
// main.mjs, one ES module (bundled, imports only node: built-ins) whose default export is the Extension. See
// https://github.com/billwang7599/kothar-sample-extension.
export type ExtensionManifest = {
  // The Extension's id, and its folder's name: lowercase letters, digits and dashes.
  id: string
  name: string
  // 1.2.3. The Marketplace offers an update when the latest release's version differs from the installed one.
  version: string
  author: string
  description: string
  // The extension API version the extension is written for.
  api: 1
  // Everything the extension does through the extension API. Kothar shows the list before install, and won't start an
  // extension that does more: an Extension field or a host call it didn't list.
  uses: ExtensionUse[]
  // Says it keeps working while it's on, with nothing on screen, as a watcher or poller does. The install and turn-on
  // confirms show it as a "Runs in background" tag; it changes nothing about how Kothar runs the extension. Leave it out
  // unless it's so; Kothar keeps only true.
  background?: boolean
}

export type ExtensionUse =
  // Extension fields: tools, toolsFor; and host.callTool
  | 'tools'
  | 'mcpServers'
  // instructions, prompts
  | 'instructions'
  // onPermissionRequested, turnOptions, and host.requestPermission
  | 'permissions'
  // transformMessage, transformOutput
  | 'transforms'
  // onEvent, onTurnStarted, onTurnCompleted, onStatusChanged, onSessionEnded, onChatCreated, onChatRemoved,
  // onChatArchived, onMessagesRemoved, onSpaceRemoved, onLimitReached, watchesLimits, onStart, onStop,
  // onDependencyChanged
  | 'events'
  // panels, noteViews, marketplace, processes, onProcessAction, onProcessesChanged, onWaitAction, and host.wait, endWait, askUser,
  // processes, processAction, processesChanged
  | 'panels'
  // commands, statusLine, messageActions, composerToggles, and host.toggled, setToggle
  | 'commands'
  // settings, spaceSettings, migrateSettings, upgrades, settingsView, onSettingsChanged, and host.spaceValues,
  // setSpaceValue
  | 'settings'
  | 'chats'
  | 'setup'
  // memory, and host.globalInstructions. Before chatFiles it also gave host.chatStorage and everyChatStorage, and an
  // extension that lists it still gets them.
  | 'memory'
  // host.chatStorage, everyChatStorage: files the extension keeps in a chat's own folder (chats/<id>/), such as a
  // space's data under a subfolder named for it. Not the chat's log, memory or the user's folders.
  | 'chatFiles'
  // Host calls: chats, chat, read, space, messages, message, reaches, reachable, usage; and onTurnSent, onActivity,
  // onUsage.
  | 'readChats'
  // send, report, createChat, retry, continue, interrupt, addContextFile; and modelRoles
  | 'sendMessages'
  // host.reviewSubagent: merges, squashes, keeps or discards subagents' changes, as the buttons under a report do
  | 'reviewSubagents'
  // accounts, useAccount, skipEngine
  | 'accounts'
  // run, spawn, openTerminal, reveal, openInEditor; and Node's child_process, worker_threads and cluster
  | 'run'
  // complete
  | 'models'
  // Node's own APIs, not the host: fetch, WebSocket, node:http, https, net, tls, dns and the like
  | 'network'
  // host.home; and Node's own APIs: node:fs, for anything outside host.storage
  | 'files'
  // host.callTool on Browser's tools (with tools): pages in the user's signed-in Chrome. A core feature that acts as the
  // user outside Kothar gets a use of its own, so the install confirm names it; calling its tools without it is refused.
  | 'browser'

// A moment: an ISO string, epoch ms or a Date.
export type TimeWordsWhen = string | number | Date

// One way to word a time (host.time; the core's time-words.ts). Words are English; clock times, weekdays and dates follow
// the user's locale and time zone. A time that doesn't parse gives ''.
export interface TimeWords {
  // How long ago, in a list row: "just now", "5m", "3h", "2d", then the day: "Dec 3" ("Dec 3, 2025" another year).
  ago(at: TimeWordsWhen, now?: TimeWordsWhen): string
  // The same inside a sentence, as in "Edited 3h ago": "just now", "5m ago", "3h ago", "2d ago", "on Dec 3".
  agoSentence(at: TimeWordsWhen, now?: TimeWordsWhen): string
  // When something happened: the time today ("3:40 PM"), "Yesterday", else the day ("Dec 3"). withTime: the time on
  // every day ("Yesterday 3:40 PM"); today: "Today 3:40 PM"; seconds: the time to the second.
  moment(at: TimeWordsWhen, options?: { now?: TimeWordsWhen; withTime?: boolean; today?: boolean; seconds?: boolean }): string
  // When something ahead happens: "6:00 PM", "tomorrow at 9:30 AM", "Monday at 6:00 PM", "Dec 14 at 6:00 PM".
  ahead(at: TimeWordsWhen, now?: TimeWordsWhen): string
  // The same, ending a sentence such as "It resets …": "at 6:00 PM", "tomorrow at 9:30 AM", "on Monday at 6:00 PM".
  reset(at: TimeWordsWhen, now?: TimeWordsWhen): string
  // How long, short: "40s", "5m", "1h 30m", "2h", "3d". Without seconds, under a minute is "under a minute".
  span(ms: number, options?: { seconds?: boolean }): string
  // Everything, for a hint: "Saturday, November 28, 2026 at 10:30:00 PM EST".
  full(at: TimeWordsWhen): string
}
