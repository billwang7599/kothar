---
title: Usage and cost
description: What engines report their model calls used, how close each account is to its usage limits, and where you see both.
---

Kothar keeps what engines report their model calls used: each turn's, and each one-shot call extensions make, such as
memory summaries.

## What each engine reports

| Engine | Tokens | Cost |
|---|---|---|
| Claude Code | Yes, per model | Yes |
| OpenCode | Yes | Yes |
| Codex | Yes | No |
| Antigravity CLI | Yes | No |

Costs are the engines' own figures at API prices. On a subscription, your bill is worked out differently, so read them
as a guide.

## Where you see it

- **The chat header** shows a quiet total. For a space, it includes its subagents. Hover it for the breakdown.
- **What was sent** (from the Inspector extension), folded under each of your messages, has a row with what that turn
  used.
- **The Inspector tab** lists model calls made outside a turn. Its icon starts hidden: open it from **⌘P**.

## Where it's kept

Each chat keeps its usage in its own `usage.jsonl`, apart from its log. Forgetting or deleting messages doesn't remove
what they cost, and memory never sees these numbers. When a subagent is removed, its usage moves to the chat that started it, so the
space's total stays right. Deleting a space deletes its usage.

## Build on it

Extensions read usage with the `onUsage` hook and `host.usage`. See the
[budget example](/docs/build/reference/events/#onusage).

## Usage limits

Claude Code and Codex also say where your account stands against its usage limits: the current session (a few hours)
and the weekly limits. Antigravity CLI says it when you ask with `/usage` (below). Kothar keeps the latest for each account and shows it in two places:

- **Settings → Usage** lists each account of those engines with every limit, how much of it is used, and when it resets.
  Older versions of Claude Code only say whether a limit is **Fine**, **Getting close** or **Reached**
  while a chat runs, so its limits show that word, until you ask with `/usage` (below).
- **A chat's top bar** has a small ring beside what the chat cost. It always fills for the current session. It turns
  red when the session or a weekly limit is getting close or reached; hover it to see which, such as *Weekly, all
  models: 86% · resets Fri 3:00 pm*. When it's the session, it also says when it resets beside the ring, such as
  *Resets 3:40 pm*. It only reflects the account the chat runs on now, so switching accounts switches the ring. An
  engine that reports no session limit fills it for whichever limit is closest. Click it to open **Settings → Usage**.
  The ring stays in a narrow window, where the cost hides. Hover over the cost to see every limit, such as *Weekly, all models: getting
  close · resets Fri 3:00 pm*. A limit covers everything on the account, not just that chat.

Engines say this while a chat runs, and the numbers move during a turn. Kothar never checks by itself. So an account shows what was true the last time a chat ran on it, or you last asked
(below), with **Updated …** beside it, and an account no chat has run on or asked about yet shows nothing. A limit the engine hasn't mentioned for a while says when it last did, such as *updated 3h ago*.

### Ask with /usage

Send **`/usage`** on its own in any chat (it's also in the **/** list). Kothar asks the chat's engine, on the account the
chat runs on, and shows the answer as a card in the chat: each limit with how much is used, a bar, and when it resets.
**Full text** shows the engine's own words, in case a line didn't fit a row, and you can copy them.

| Engine | What /usage shows |
|---|---|
| Claude Code | Your plan's limits, from Claude Code's own `/usage` |
| Codex | Your ChatGPT plan's limits, from Codex's own rate-limit check |
| Antigravity CLI | Your Google sign-in's quota, from `agy usage` |
| OpenCode, ACP agents | That the engine doesn't report usage limits, and what the chat has used |

- It isn't a turn: no model is called, it costs nothing, and the agent never sees it. Memory leaves the card out.
- Sent while the agent is working, the card shows where it arrived, between the turn's steps, and stays in view when
  those steps fold.
- The numbers also update that account's limits, so the ring and Settings → Usage show them too.
- It only runs when you send it. Kothar never checks on its own.
- If the engine can't say (signed out or offline), the card says why in its words.
- An API key has no plan limits to report, so on an API key account the card says so, with what the chat has used:
  its tokens, and its cost where the engine reports one. The same goes for an engine that reports no limits at all.

### Free limit resets

Claude sometimes gives a few free **limit resets**, which start a limit over at once. You can only see and use them on
Claude's own usage page. When a chat hits a Claude usage limit, its error offers **Use a reset** beside **Switch account**.
Kothar asks first, since you only get a few, then opens that page in your browser, where you click **Reset for free**
yourself; **Try again** then shows. Until the limit resets it shows only after one of those, since trying sooner would
hit the same limit. Settings → Usage links to the same page. Kothar never clicks anything there or reads it.

The limits Kothar shows are kept in `accounts/<engine>/<account>/usage.json` in Kothar's main folder (`~/Library/Application Support/Kothar/`), one file per account.
