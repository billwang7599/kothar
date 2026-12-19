# Chat and message box audit (in progress)

Status: paused before any findings were logged. Nothing in the app has been changed yet.

## Where it stopped

- Branch `fix/audit-chat`, based on #1239 (`feat/intro-autoadvance-perf`). No PR opened yet.
- The test setup on kothar-ci is in `~/audit-chat/`:
  - `repo/` is a copy of this branch with `npm ci` done; `dist/` is its built UI.
  - `serve.mjs` and `start.sh <name> <port> repo dist` start the core with the fake engine on a throwaway main folder
    (`garage-<name>`). The engine's reply comes from the name in `~/audit-chat/scenario`: `rich` (thinking, a command,
    a small edit, a 40-line new file with a long path, a failed command, a table, code, an unbroken string, a long URL),
    `slow` (long stream, for steering and queueing), `error`, `limit`, `plan` (submit_plan), `subagent`, `short`,
    `long`. Steering is on.
  - `lib.mjs` has the Playwright helpers (open, send, idle, shot); `a1.mjs` sends `rich` and `long` in Home, then
    screenshots the transcript at 1440, 900, 700, 480 and 360 px in light and dark.
  - The first pass ran (44 screenshots in `~/audit-chat/shots/a1/`). They haven't been looked at yet.
- The server was stopped; restart it with `~/audit-chat/start.sh a 4500 repo dist` and note the PID it prints.

## Left to do

1. Go through `shots/a1` and log findings below (blocker / should-fix / nice, with steps and screenshot paths).
2. Break things on purpose: double-click Send, send while a reply streams (Enter steers, Option+Enter queues), Esc at
   odd times, reload mid-reply, paste huge text, attachments and images, quotes, the slash tray, the permissions shield,
   the plan card (Approve, Edit, Choose steps, Cancel), subagent rows, errors and retry, the usage-limit notice.
3. For each finding, ask the five questions: why the user clicked, what they expected, what should happen, what would
   make it smoother, and what friction got them there.
4. Fix blockers and should-fix items one small commit each, with a test that fails on old code and before/after
   screenshots. Scroll, follow and older-message loading go to CHAT-SCROLL-ERRATIC instead; Settings, Browser,
   Marketplace/MCP cards, the intro and extension manifests are off limits.
5. Run the perf check if `npm run` lists one, open a stacked PR on the top of the stack and link it with `gh stack link`.

## Findings

None logged yet.
