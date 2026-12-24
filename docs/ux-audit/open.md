# UX audits: what's still open

The UX audits of 28 Nov and 19 Dec 2026 (the whole app, the core's reliability, the chat and message box) are done:
every Blocker and Major is fixed, and their reports were removed from the repo once nothing still pointed at them
(they're in git history). What they left open, all small and none rechecked since 19 Dec:

- **Usage-limit notice offers Try again too early.** A turn ending on a usage limit says when it resets but offers
  Try again, which hits the same limit. Before the reset offer what works (switch account, or wait and send at the
  reset), keep the engine's own words ("5-hour"), and use the warning tone. Reconnect's pause until the reset may
  already cover it; check.
- **Approve leaves no mark where the work starts.** After Approve the plan card up the page turns Approved, and the
  reply lands at the bottom with nothing saying why the agent started. A quiet "Approved the plan" row there would.
- **The plan card keeps about 40 px empty on its right** for its corner icon, so at narrow widths its steps wrap
  sooner than they need to.
- **Steering a reply that has no steps** shows "Steering in at the next step", then lands after the reply as a new
  message. Seen on the fake engine only; check on a real one.
- **Esc while typing stops the reply** (the draft stays). Someone pressing Esc to clear their text stops the agent.
  Noted, not decided.
- **Below 375 px** the chat header's Right sidebar button is cut off. Browser only: the desktop window can't be that
  narrow (`MIN_WINDOW_PX`).

Testing notes worth keeping: Plan first isn't offered in Home (`keepsContext`), so plan runs need a space; the fake
engine reads one scenario for every turn; a usage limit shows only once the turn ends with an error, as real engines
end it.
