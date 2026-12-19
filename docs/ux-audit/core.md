# Core audit (reliability and data safety)

Done. C-01 to C-03 were fixed in fix/core-save-blocker; C-04 to C-06 in fix/core-audit-2.

## Blocker

### C-01: a chat whose log can't be written gets stuck running, and Kothar can't quit
A full disk, a permission taken away, or a read-only drive under the main folder.

Repro (`packages/core/src/unwritable-garage.test.ts`, fails on current code):
1. Start a turn that waits on a permission card.
2. Make the chat's `log.jsonl` read-only.
3. Answer the card.

What happens: `append` (core.ts) throws from `appendFileSync`. The answer fails with Node's raw
"EACCES: permission denied, open …". The turn's end can't be logged, so `endTurn` throws before it sets the chat idle.
`lostChat` (turn.ts) only cleans up when the folder is *gone*, so the chat stays running with its session open. Stop
goes through the same `endTurn` and sticks too. `core.close` waits for every chat to stop, so quitting hangs.
A partial write on ENOSPC can also leave a torn line in the middle of the log once later appends work. `readLog` then
refuses the whole chat as damaged.

Fixed (fix/core-save-blocker):
- `append` and `saveChat` (core.ts) keep what they couldn't write in memory (`Chat.unwritten`, `infoUnsaved`) and say
  so once in plain words (`plainFsError`). The next save that works writes it first; quitting tries once more.
- They still throw only when the chat's folder is gone, which keeps `lostChat` working.
- `rewriteLog` callers (message-edits.ts) clear the backlog once it succeeds.
- `appendEntries` cuts a write that failed part way back to the old size. `readLog` opens a log with a cut-off write
  glued to a later entry, and one it can't mend because the folder is read-only.

### C-04: after a crash and a restart of the Mac, Kothar may refuse to open, saying it's already running
`<main folder>/kothar.lock` held only a pid. A crash (or power cut) leaves it behind; after the Mac restarts, new
processes get low pids again, so the old one often belongs to something else that runs. `lockGarage` took that as a
live Kothar, and the app showed "Kothar is already running… Quit the other Kothar" with no other Kothar to quit, on
every launch, until the file was deleted by hand.

Repro (`packages/core/src/garage-lock.test.ts`): a lock naming a live non-Kothar pid, written before the last boot.

Fixed: the lock also holds when its process started. A lock older than the last boot, or whose pid's process started
at another time (ps), is stale and taken over. When ps can't say, a running pid still counts.

## Should-fix
- C-02 (fixed with C-01): `updateChat` → `saveChatFile` failing on a full disk threw out of `endTurn` after idle,
  which skipped the subagent's report and the queued messages. Both now run; a queue that can't be saved runs from
  memory and is told in plain words, once.
- C-03 (fixed with C-01): when a chat's folder is read-only, the queue file couldn't be removed after its messages
  ran, so the next start sent them again.
- C-05 (fixed): an engine killed mid-reply by something outside Kothar (macOS short of memory, Activity Monitor) ended
  the reply with "Claude Code exited with code null" (Codex, ACP agents and pi alike). Repro: kill -9 the engine's pid
  while it replies. Now: "Claude Code stopped before it finished: something outside Kothar ended it, such as macOS
  running low on memory." Other exit codes read "stopped unexpectedly (exit code 1)." (`adapters/exit-words.ts`)
- C-06 (fixed): an engine uninstalled or moved after Kothar last looked (npm uninstall, an nvm switch) ended the next
  reply with "spawn claude ENOENT", or sandbox-exec's "execvp() of 'claude' failed". Now: "Kothar couldn't find
  claude. It may have been uninstalled or moved: install it again, then try once more." (`spawnFailure`,
  `sandboxedFailure` in machine.ts)
- C-07 (fixed): a main folder Kothar can't write to at start (read-only drive, permissions taken away) stopped it
  with "EACCES: permission denied, open '…/kothar.lock'". Now one plain sentence naming the folder (`holdGarage`).

## Small (fixed)
- C-08 (fixed): two windows answer the same permission card; the slower one got `No pending permission request
  "x-1a2b…"`, with the raw id. Now that click changes nothing and only that window hears `request.answered`: its card
  shows the other window's answer with a quiet "in another window" easing in beside it (`AnsweredElsewhere`). Questions
  the same. A card that was never answered (its turn ended) is still refused, in words with no id.
- C-09 (fixed): a clock set back between a subagent's last entry and its report in the lead's log (`restartedWorker`
  compared ISO times) could report a finished subagent a second time after a restart. Reports now carry `upTo`, how
  many entries the subagent's log held, and a restart compares that with the log's length. Older reports without it
  still compare times.
- C-10 (fixed): "Kothar is already running" named the pid but not the other copy. The lock now records the app's path
  or the terminal command and the Mac user: "It's the Kothar app at /Applications/Kothar.app (process 123)", or "It's
  Kothar started in a terminal with npm run dev (process 123, run by the Mac user sam)".
