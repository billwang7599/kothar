---
title: Engines
description: Turn on Claude Code, Codex, OpenCode, Antigravity CLI or any ACP agent, sign in, and manage accounts.
---

An **engine** is a coding-agent CLI that Kothar drives in the background. Kothar never opens an engine's own terminal
UI. You do everything in Kothar.

| Engine | Notes |
|---|---|
| **Claude Code** | Asks before tools run, so permission cards work fully. Reports tokens and cost. |
| **Codex** | Reports tokens, not cost. |
| **OpenCode** | Runs with providers and API keys you add in Kothar, or [local models](#local-models). Reports tokens and cost. |
| **Antigravity CLI** | Google's agent that replaces Gemini CLI for personal accounts. Asks before edits, commands and extension tools. Runs with the Google sign-in you made with `agy` in a terminal, or a Gemini API key you add in Kothar. Reports tokens, not cost. |
| **Any ACP agent** | Any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com), added by you. |

## Turn an engine on

Every engine starts off. Open **Settings → Engines**. Each engine shows where it stands, in the same words as **Pick
your AI**:

- **Ready**: on, installed and signed in.
- **Installed · off**: installed and signed in, but switched off.
- **Not signed in**: sign in under **Accounts**.
- **Not installed**: copy the install command shown under it, run it in a terminal, then click **Check again**. It also
  sees a sign-in you did in a terminal.

Turn on the ones you want.

Pick a chat's model and thinking level in its message box, any time it isn't replying. Picking a model picks its engine
too.

## Clean sessions

Each message starts a fresh engine session. Kothar gives it what it needs: the chat's memory, its context and the tools
of the extensions that are on. Sessions start clean, so your engine's own plugins, hooks and personal MCP servers
aren't loaded. Add MCP servers in Kothar instead (see [Extensions](/docs/extensions/)).

### Antigravity CLI

Kothar runs `agy acp` with a settings folder of its own for each session (`--gemini-dir`), made fresh and removed
after. Nothing from `~/.gemini` loads: no settings, rules or `GEMINI.md`, MCP servers, hooks, plugins, skills or saved
conversations. Your Google sign-in still works, because agy keeps it in the macOS keychain, not in that folder.
Kothar's instructions go at the end of agy's system prompt.

- **Install and sign in:** run `curl -fsSL https://antigravity.google/cli/install.sh | bash`, then run `agy` in a
  terminal once and sign in with Google. Then click **Check again** in **Settings → Engines**.
- **API keys:** get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey), then in **Settings →
  Engines → Accounts**, under **Antigravity CLI**, click **Add account…**, paste it and click it to use it. Kothar hands it to each
  session as `GEMINI_API_KEY` and picks agy's **Gemini API key** sign-in.
- **Accounts:** Kothar can't sign in to Antigravity CLI for you. agy keeps one Google sign-in for the whole Mac (the
  account marked **signed in on this computer**); switch it with `agy` in a terminal.
- **Models and thinking levels:** the models your account offers (such as Gemini 4 Hydrogen), each with agy's
  thinking levels: Low, Medium, High and Extra.
- **Permissions:** Kothar runs agy in its **Default** mode, so it asks before edits and commands, never in its **Auto**
  mode. Kothar's own tools run without asking; MCP tools from other servers ask unless **Use MCP tools without
  asking** is on, as in **Allow within space**.
- **What still loads:** a project's own `AGENTS.md` or `GEMINI.md`, its `.agents/` rules, MCP servers, hooks, plugins
  and skills. agy has no switch to turn those off. Kothar's sandbox applies to them either way.
- **Engine tools:** agy can't turn off its own tools one by one, so **Settings → Tools and context** doesn't list
  them.
- **Usage limits:** a used-up quota shows as a usage limit, the same as on the other engines.

## Accounts

You can keep more than one account per engine. **Settings → Engines → Accounts** lists them for each engine that's on,
like picking a Wi-Fi network.

- **Each account is one row:** the email it's signed in as, then a grey line saying what it is, such as
  **Claude Max · signed in on this computer** or **Claude Pro · added in Kothar**. An API key shows as **API key ending
  1234**. Accounts have no names of their own; the email is the name.
- **Click an account to use it.** A check marks the one in use. Arrow keys move between rows and Enter picks.
- **Add account…**, at the bottom, offers **Sign in with Claude** (or the engine's own sign-in) and **Use an API key**.
  There's nothing to name first. On OpenCode, pick the provider and how to sign in. Antigravity CLI takes API keys only.
- **Remove** is in the row's **⋯** menu, which shows when you point at a row. Kothar asks
  first. The one you're signed in to on this computer can't be removed here.

Saved accounts stay in Kothar's main folder. Accounts saved with a name by an earlier version keep working; only the
name is gone.

### Local models

OpenCode can run models from a server on your computer: [Ollama](https://ollama.com), LM Studio, llama.cpp's server,
vLLM or anything else with an OpenAI-compatible API. There's nothing to sign in to.

1. Start the server and get a model that can use tools, such as `ollama pull qwen3`.
2. In **Settings → Engines → Accounts**, under OpenCode, click **Add account…** and pick **Local models**.
3. The address is filled in for Ollama (`http://localhost:11434`). Change it for another server, then click **Save**.

Kothar reads the server's models only when you click **Save**, or **Check again** in the row's **⋯** menu, never in the
background. They show in the model picker under OpenCode, whichever OpenCode account is in use. To pick up a model you
added later, use **Check again**. If the server wants a key, click **Needs a key?**. Kothar sends the key to that address
only; change the address and you type it again.

- **localhost is the computer Kothar runs on.** If you opened Kothar from your phone or another computer, or it runs on
  a server, `localhost` still means Kothar's computer, not the one in front of you. For a model server on another
  machine, type that machine's address, and set the server to accept connections from your network.
- **Models that can't use tools are left out.** Agents need tools to read and edit files. The row says how many were
  left out; point at it to see which. Ollama says which models can; other servers don't, so all of theirs are offered.
  Models Ollama runs in its own cloud aren't listed, since they aren't local.
- **Give your models a long context.** Many servers start with about 4k tokens, too short for an agent: the start of the
  chat is dropped or the message fails. Set it to 64k: **Context length** in Ollama's settings (or
  `OLLAMA_CONTEXT_LENGTH=65536 ollama serve`), the context length you load the model with in LM Studio, or `-c 65536` for
  llama.cpp. Kothar can't change it for you. The row warns when the server says a model gets less than it should; Ollama
  and LM Studio say so only for a model that's loaded when Kothar checks.
- **Memory may use another model.** Chats with a local model go to your server, but Memory writes its summaries with the
  model in **Settings → Engines → More → Summaries**. Pick a local one there to keep those on your computer too.
- **If something's wrong, the row says what:** the server isn't running, it has no models, it turned down the key, or
  none of its models can use tools.

### When a sign-in expires

Engine logins don't last forever. When a message fails because its account's sign-in expired or was refused, Kothar
marks that account **Signed out** and puts a **Sign in again** button on the failed message, and on the account's row
in **Settings → Engines → Accounts**.

- **Sign in again** runs the same sign-in as **Add account…**, into the same account, so its settings and usage
  history stay. Finish in the browser; paste the code there if the engine asks for one.
- Once it's signed in, the message's note just says **Signed in!**. Send your message again to keep going.
- Kothar never switches to another account by itself. API key accounts can't sign in again: remove the key and add a
  new one.

## Usage limits

With [Account switching](/docs/extensions/usage-limits/) installed and on, Kothar keeps a chat going when it hits a
usage limit:

1. It switches the engine to the next saved account and carries on the turn.
2. Once every account on that engine is used up (or the engine keeps none), it moves the chat to the next model in its
   list under **Settings → Engines → Models** that runs on another engine, and carries on there. The chat's model
   picker shows the model it moved to.
3. When the limit resets, chats go back to the first model in their list.

The agent continues from where it stopped, or gets your message again if it hadn't started. A line in the chat says what
happened, such as *Claude Code hit its usage limit, moved to Codex · gpt-6 until 3:00 PM and continued*. It takes the
place of the red usage-limit error and stays in view when the turn's steps fold. If nothing else can run, the limit
shows as usual, as a red error with when it resets.

Its page in Settings, under **Installed**, has one switch, **Then move to the next model in the list** (on), and lists each engine's saved
accounts: switch one off to leave it out, and move them up or down to set the order they're tried in. The order of
engines is your model list; there's nothing else to set.

## Models

**Settings → Engines → Models** lists the models chats run, in order. **More → Models for other work** has a list for each other
role: subagents, summaries, and roles extensions add, such as Planning (Plan), Searching (Research) and Review (Second opinion, which picks the first model
on another engine than the chat's). A chat runs its own pick, or else the first
listed model the engine offers. A list can mix engines: with [Usage limits](#usage-limits) on, a chat moves down the
list to another engine when its own is used up.

## Engine tools

**Settings → Tools and context** lists each engine's own tools under **Engine tools**, with a switch for each.
They aren't counted in its token total: the engine describes them to its model itself, so Kothar never sees that text. Tools in the **Replaced by
Kothar** group, which Kothar has its own version of (subagents, background shells, skills, plan modes), and tools in
**Outside Kothar**, which act out of its sight (schedules, notifications, publishing), start off. Commands, edits, reads and searches stay on.

The **Let engines use their own tools** switch, and one per engine, turn every engine tool off, so the agent has only Kothar's
tools. Your per-tool choices come back when you turn it on again.

## Add an ACP agent

Any agent that speaks the Agent Client Protocol can run in Kothar, such as Gemini CLI (`gemini --acp`).

1. Open **Settings → Engines → More → Add ACP agent**.
2. Fill in:
   - **Name**, such as `Gemini CLI`.
   - **Command**, such as `gemini`.
   - **Arguments**, such as `--acp`.
   - **Environment**, one `KEY=value` a line, such as an API key.
   - **Writable folders**: folders the agent may write besides the chat's folder while sandboxed, such as its own
     config folder (`~/.gemini`).
3. Turn it on like any other engine.

Kothar starts the agent in each chat's folder, sandboxed. Sign in to the agent with its own CLI first.
