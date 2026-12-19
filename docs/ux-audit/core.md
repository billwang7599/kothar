# Core audit (reliability and data safety)

In progress. Baseline: every core test passes on kothar-ci at the stack top (420ac12f).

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

## Should-fix
- C-02 (fixed with C-01): `updateChat` → `saveChatFile` failing on a full disk threw out of `endTurn` after idle,
  which skipped the subagent's report and the queued messages. Both now run; a queue that can't be saved runs from
  memory and is told in plain words, once.
- C-03 (open): a `queue.json` that can't be removed after its messages ran (read-only folder) sends them again at the
  next start, if the folder is still read-only to the removal but readable.
