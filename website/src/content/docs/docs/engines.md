---
title: Engines
description: Turn on Claude Code, Codex, OpenCode, pi, Gemini CLI, Antigravity CLI or any ACP agent, sign in, and manage accounts.
---

An **engine** is a coding-agent CLI that Kothar drives in the background. Kothar never opens an engine's own terminal
UI. You do everything in Kothar.

| Engine | Notes |
|---|---|
| **Claude Code** | Asks before tools run, so permission cards work fully. Reports tokens and cost. |
| **Codex** | Reports tokens, not cost. |
| **OpenCode** | Runs with providers and API keys you add in Kothar. Reports tokens and cost. |
| **pi** | Never asks before running a tool, so only the sandbox limits it. Reports tokens and cost. |
| **Gemini CLI** | Asks before edits, commands and extension tools. Runs with a Gemini API key you add in Kothar, or the sign-in you made with `gemini` in a terminal (Google, `GEMINI_API_KEY` or Vertex AI). Reports no usage. |
| **Antigravity CLI** | Google's agent that replaces Gemini CLI for personal accounts. Asks before edits, commands and extension tools. Runs with the Google sign-in you made with `agy` in a terminal, or a Gemini API key you add in Kothar. Reports tokens, not cost. |
| **Any ACP agent** | Any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com), added by you. |

## Turn an engine on

Every engine starts off. Open **Settings → Engines**. Each engine shows where it stands, in the same words as **Get
started**:

- **Ready**: on, installed and signed in.
- **Installed · off**: installed and signed in, but switched off.
- **Not signed in**: sign in under **Accounts**.
- **Not installed**: copy the install command shown under it, run it in a terminal, then click **Check again**.

Turn on the ones you want.

Each chat picks its engine, model and thinking level from its header and message box, between turns.

## Clean sessions

Each message starts a fresh engine session. Kothar gives it what it needs: the chat's memory, its context and the tools
of the extensions that are on. Sessions start clean, so your engine's own plugins, hooks and personal MCP servers
aren't loaded. Add MCP servers in Kothar instead (see [Extensions](/docs/extensions/)).

### Gemini CLI

Kothar runs `gemini --acp` with a Gemini home folder of its own for each session, so nothing from `~/.gemini` loads
except your sign-in: no settings, extensions, skills, hooks, `GEMINI.md` files or saved chats. A project's own
`GEMINI.md` and `AGENTS.md` aren't read either. Kothar's instructions go at the end of Gemini's system prompt.

- **Signing in with an API key:** Google no longer lets personal Google accounts sign in to Gemini CLI ("This client
  is no longer supported for Gemini Code Assist for individuals"). Get a key at
  [aistudio.google.com/apikey](https://aistudio.google.com/apikey), then in **Settings → Engines → Accounts**, under
  **Gemini CLI → Add API key**, give it a name, paste the key and click **Add**, and make it active. Kothar hands
  the key to each Gemini session as `GEMINI_API_KEY` and tells Gemini to use it, even if `~/.gemini` says you
  signed in with Google. For a personal Google account without a key, Google points to Antigravity CLI instead.
- **Your own sign-in:** with the **Default** account active, Kothar uses whatever `gemini` uses in a terminal: a
  Google sign-in (Workspace and paid Code Assist accounts still work), `GEMINI_API_KEY` from your shell, or Vertex
  AI. If Gemini refuses it, **Settings → Engines** shows Gemini's own reason and what to do.
- **Models:** the ones your account offers, including Gemini's two **Auto** choices. Gemini CLI has no thinking
  levels to pick.
- **Accounts:** add as many API keys as you like. Kothar can't run Google's sign-in itself, so there's no
  **Sign in…** for Gemini: the only Google sign-in is the one `gemini` keeps for the whole Mac (the **Default**
  account).
- **Usage limits:** a used-up quota, or a rate limit Gemini gives up retrying, shows as a usage limit, the same as
  on the other engines.

### Antigravity CLI

Kothar runs `agy acp` with a settings folder of its own for each session (`--gemini-dir`), made fresh and removed
after. Nothing from `~/.gemini` loads: no settings, rules or `GEMINI.md`, MCP servers, hooks, plugins, skills or saved
conversations. Your Google sign-in still works, because agy keeps it in the macOS keychain, not in that folder.
Kothar's instructions go at the end of agy's system prompt.

- **Install and sign in:** run `curl -fsSL https://antigravity.google/cli/install.sh | bash`, then run `agy` in a
  terminal once and sign in with Google. Then click **Check again** in **Settings → Engines**.
- **API keys:** get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey), then in **Settings →
  Engines → Accounts**, under **Antigravity CLI → Add API key**, paste it and make it active. Kothar hands it to each
  session as `GEMINI_API_KEY` and picks agy's **Gemini API key** sign-in.
- **Accounts:** there's no **Sign in…** for Antigravity CLI. agy keeps one Google sign-in for the whole Mac (the
  **Default** account); switch it with `agy` in a terminal.
- **Models and thinking levels:** the models your account offers (such as Gemini 4 Hydrogen), each with agy's
  thinking levels: Low, Medium, High and Extra.
- **Permissions:** Kothar runs agy in its **Default** mode, so it asks before edits and commands, never in its **Auto**
  mode. Kothar's own tools run without asking; an extension's MCP tools ask unless you let them run.
- **What still loads:** a project's own `AGENTS.md` or `GEMINI.md`, its `.agents/` rules, MCP servers, hooks, plugins
  and skills. agy has no switch to turn those off. Kothar's sandbox applies to them either way.
- **Engine tools:** agy can't turn off its built-in tools one by one, so **Settings → Engines → Advanced** doesn't list
  them.
- **Usage limits:** a used-up quota shows as a usage limit, the same as on the other engines.

## Accounts

You can keep more than one account per engine.

1. Open **Settings → Engines → Accounts**. It lists the engines that are on.
2. Under **Add account**, pick the provider and sign-in method: **Sign in…** opens the engine's sign-in; with
   **API key**, paste the key and click **Add**. Gemini CLI and Antigravity CLI take API keys only (**Add API key**).
3. Pick which account is active for each engine.

Saved accounts stay in Kothar's main folder. The **Account rotation** extension (off by default) switches to the next saved
account when one hits its usage limit, and carries on the turn. Its **Options…** list each engine's saved accounts:
switch one off to leave it out, and move them up or down to set the order they're tried in.

## Models

**Settings → Engines → Models** lists your preferred models per engine, in order, for each role: chatting, workers, and roles
extensions add, such as Planning (Plan) and Searching (Deep Research). A chat runs its own pick, or else the first
listed model the engine offers.

## Engine tools

**Settings → Engines → Advanced** lists each engine's built-in tools, with a switch for each. Tools in the **Replaced by
Kothar** group, which Kothar has its own version of (subagents, background shells, skills, plan modes), and tools in
**Outside Kothar**, which act out of its sight (schedules, notifications, publishing), start off. Commands, edits, reads and searches stay on.

The **Engine tools** master switch, and one per engine, turn every built-in tool off, so the agent has only Kothar's
tools. Your per-tool choices come back when you turn it on again.

## Add an ACP agent

Any agent that speaks the Agent Client Protocol can run in Kothar, such as Gemini CLI (`gemini --experimental-acp`).

1. Open **Settings → Engines → Add ACP agent**.
2. Fill in:
   - **Name**, such as `Gemini CLI`.
   - **Command**, such as `gemini`.
   - **Arguments**, such as `--experimental-acp`.
   - **Environment**, one `KEY=value` a line, such as an API key.
   - **Writable folders**: folders the agent may write besides the chat's folder while sandboxed, such as its own
     config folder (`~/.gemini`).
3. Turn it on like any other engine.

Kothar starts the agent in each chat's folder, sandboxed. Sign in to the agent with its own CLI first.
