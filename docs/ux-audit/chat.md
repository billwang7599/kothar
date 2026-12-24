# Chat and message box audit

Done on 19 December 2026, on the fake engine, headless Chromium on kothar-ci, at 1440, 1000, 900, 700, 480 and 360 px,
light and dark. Screenshots aren't in the repo: they're in the space's folder under `night/audit-chat-shots/` (`a1/`
the transcript at every width, `b1/`–`b6/` the break-it runs, `before/` and `after/` the two fixes).

**Blockers: none. Should-fix: 4, 3 fixed here (S3 is for the wake-at-reset subagent). Nice: 7.**

## How it was tested

- A throwaway main folder and Kothar's core on the fake engine (`~/audit-chat/` on kothar-ci). A one-word file picks the
  reply: a rich one (thinking, a command, edits, a 40-line diff with a long path, a failed command, a table, code, an
  unbroken string, a long URL), a slow one for steering and queueing, an error, a usage limit, a plan, a subagent.
- Played like an impatient user: double-click Send, send while a reply streams (Enter steers, Option+Enter queues), Esc
  mid-reply and with a draft typed, reload mid-reply, paste 100 KB, attach files with long names, select and quote,
  `/`, the shield, a plan (Approve, Edit, Choose steps, Cancel, writing back instead), a subagent, an error, a usage
  limit.

What held up, with nothing to fix: one message from a double-clicked Send; steer and queue rows with their ×; Esc stops
and says Interrupted with Send again, and keeps a typed draft; a reload mid-reply picks the stream back up; a huge paste
becomes a file, with ⌘Z to put it back; long file names cut in the middle; a quote is its own block in the box and in the
sent message; the `/` tray; the shield menu; the plan card inline with Approve, Edit, Choose steps and Cancel; an error
in plain words with Try again and Details.

## Should-fix

### S1. A plan you wrote back to still says "Waiting for you", but nothing else does (fixed)

- **Steps:** Plan first on, ask for a plan, then instead of answering it type "Why is step 2 needed?" and send. The agent
  answers but hands in no new plan.
- **Saw:** the card still says Waiting for you with Approve, Edit, Choose steps and Cancel, but the Inbox count drops,
  the sidebar's waiting dot goes, and the box says "Message" again (`before/writeback-1440-light.png`).
- **Why they clicked:** they wanted to understand the plan before approving it. **Expected:** the plan to keep waiting
  for them, as its card says. **Should happen:** it waits again once the answer ends, so the Inbox and the sidebar keep
  pointing at it. **Friction:** a user who leaves the chat after reading the answer loses the plan: nothing outside the
  chat says it waits, and the chat looks done.
- **Fix:** Plan remembers the write-back, and when that turn ends with the plan still proposed it shows its wait again
  (`after/writeback-1440-light.png`). A newer plan handed in replaces it as before; Approve or Cancel during the answer
  leaves nothing waiting.
- **Walk-through:** ask for a plan → "Why step 2?" → the agent explains → the Inbox shows Plan ready again and the box
  says "Write back, or answer above" → Approve from the card or the Inbox.

### S2. "Cancel this plan?" offers "Cancel" and "Cancel plan" (fixed)

- **Steps:** on a waiting plan, click Cancel.
- **Saw:** a dialog whose two buttons are Cancel and Cancel plan (`before/cancel-dialog-1000-light.png`).
- **Why they clicked:** they're done with this plan. **Expected:** one clear way to drop it and one to back out.
  **Should happen:** the way out says something that can't be read as "cancel". **Friction:** both buttons say
  Cancel; the user has to stop and work out which one keeps the plan.
- **Fix:** a confirm whose answer cancels something gets **Go back** as its way out (`backOutLabel` in `controls.tsx`,
  noted in DESIGN.md → Dialog answers). Every other dialog keeps Cancel (`after/cancel-dialog-1000-light.png`).
- **Walk-through:** Cancel on the plan → "Cancel this plan?" with **Go back** and red **Cancel plan** → Go back has focus,
  so Enter or Esc keeps the plan.

### S3. The usage-limit notice offers Try again hours too early (for the wake-at-reset subagent; not changed here)

- **Steps:** a turn ends on the account's 5-hour limit (`b2/37-limit-1000-light.png`).
- **Saw:** in red, "This engine's usage limit is reached. It resets at 4:46 PM." with **Try again**.
- **Why they'd click Try again:** to get going. **What happens:** it hits the same limit at once. **Should happen:**
  before the reset, offer what works (switch account, or "Send at 4:46 PM"), and only then Try again. **Smoother:** keep
  the engine's own detail ("5-hour"), and use the warning tone, since nothing failed.

### S4. Memory's give-up toast speaks in internals (wording fixed)

- **Steps:** use the chat for a few minutes on an engine whose summary reply is malformed (the fake engine's is).
- **Saw:** "Memory: Learned couldn't check new messages: gave up after 3 tries: the reply had no list", over the
  transcript (`b1/10-big-paste-1000-light.png`).
- **Why it shows at all:** the retries stay quiet with Debug mode off; only the give-up shows, on purpose (Debug mode's
  decision: give-ups always show, since messages were skipped). Kept.
- **Friction:** the words are internals (try count, the model's reply), and the user can't act on them.
- **Fix:** the toast says what it means for them, "Learned skipped a few messages it couldn't check, and goes on with
  new ones"; the technical reason goes to the log (`GAVE_UP` in `extensions/memory/learned.ts`). Test:
  `learned-retry.test.ts` "words the give-up for the user".
- **Walk-through:** the summaries model sends something unreadable three times → one toast, "Memory: Learned skipped a
  few messages it couldn't check, and goes on with new ones" → the user reads it, knows nothing is broken, carries on.

## Nice

- **N1. Approve gives no mark where the work starts.** After Approve the card up the page turns Approved, and the
  agent's reply just lands at the bottom under the last message (`b4/51-approve-stale-1000-light.png`). A small
  "Approved the plan" row there would say why the agent started.
- **N2. The plan card keeps about 40 px empty on its right**, for its corner icon, so at narrow widths its steps wrap
  sooner than they need to (`b6/64-choose-360-dark.png`).
- **N3. Steering a reply that has no steps** shows "Steering in at the next step", then lands after the reply as a new
  message (`b1/03`–`05`). That's the fake engine; worth checking on a real engine.
- **N4. Subagent rows repeat the task twice**, in "Started subagent" and in the report's header, both cut short, and
  "SUBAGENT" in mono capitals is louder than the rest of the row (`b2/36-subagent-1000-light.png`).
- **N5. Esc while typing stops the reply** (the draft stays). Someone who presses Esc to clear their text stops the agent
  instead. It's how Stop works when Send has its place; noted only.
- **N6. Below 375 px** the header's Right sidebar button is cut off (`a1/chat-360-light-0.png`). Only in a browser: the
  desktop window can't be that narrow (`MIN_WINDOW_PX`).
- **N7. Long unbroken strings and URLs break at any letter.** It's the only way they fit; fine as it is.

## For other subagents

- **Scroll:** after Esc stops a reply, the stopped turn sits at the top with a screen of empty space under it
  (`b1/06-esc-stopped-1000-light.png`).
- **Usage-limit notice:** S3.

## Test setup notes

- Plan first isn't offered in Home (`keepsContext`), so plan runs need a space. Shift+Tab doesn't switch modes (it moves
  focus); use the Mode menu.
- The fake engine reads one scenario for every turn, so a subagent's report waking the lead reran "subagent" until the
  harness made one-shot scenarios fall back to a short reply.
- A limit only shows once the turn ends with an error, as real engines end it; a bare `limit.reached` shows nothing by
  design (the turn's error or an extension's note says it).
