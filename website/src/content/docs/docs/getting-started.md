---
title: Getting started
description: Install Kothar, turn on an engine, make your first space and get a first reply, step by step.
---

From download to a first reply takes about five minutes. Each step says what you'll see.

Kothar runs on macOS 13 or later on Apple silicon. You also need one coding agent installed and signed in once, such
as Claude Code (`claude`) or Codex (`codex`). Kothar doesn't install engines for you, but step 3 shows the command.

## 1. Download and open Kothar

[Download the latest DMG](https://kothar.sh/download), open it and drag **Kothar** into **Applications**. Then open
Kothar from Applications.

You'll see a window with **Home** at the top of the left sidebar, and a dialog over it.

## 2. Keep the work folder

The dialog is **Choose a work folder**, with a folder already filled in. Agents do all their work there: each space
gets a folder of its own inside it, and git folders are checked out there. Your own folders stay as they are unless
you let agents edit them.

Press **Enter**, or click **Use this folder**. **Choose…** picks another folder. You can change it later in Settings.

![The Choose a work folder dialog, with ~/Library/Application Support/Kothar/work filled in, and the Choose… and Use this folder buttons.](../../../assets/docs/getting-started/1-work-folder-light.webp)
![The Choose a work folder dialog, with ~/Library/Application Support/Kothar/work filled in, and the Choose… and Use this folder buttons.](../../../assets/docs/getting-started/1-work-folder-dark.webp)

## 3. Turn on an engine

**Get started** opens next: a checklist with two required steps. Under **Set up an engine**, each engine Kothar knows
shows where it stands. What to do depends on what the engine you use says:

- **Installed · off**: click **Turn on**. The line changes to **Ready** and the step folds to a green tick.
- **Not signed in**: click **Sign in…**, sign in, and come back.
- **Not installed**: copy the command shown under it, run it in Terminal, then click **Check again**.

One engine is enough. The two optional steps, built-in extensions and the Marketplace, can wait.

![The Get started checklist. Under Set up an engine, Claude Code reads Installed · off with a blue Turn on button; below it are Make your first space, Built-in extensions and Marketplace.](../../../assets/docs/getting-started/2-get-started-light.webp)
![The Get started checklist. Under Set up an engine, Claude Code reads Installed · off with a blue Turn on button; below it are Make your first space, Built-in extensions and Marketplace.](../../../assets/docs/getting-started/2-get-started-dark.webp)

## 4. Make a space for your project

A **space** is a project with its own agent, context and history. In the checklist, click **New space…** under
**Make your first space**. In the **New space** dialog, click **Choose…** and pick your project's folder. The name
fills in from the folder; change it if you like. Click **Create**.

The checklist closes itself, and the new space opens with **Start working in** and its name in the middle.

![The New space dialog over the Get started checklist, whose engine step now has a green tick. Folder reads ~/code/storefront and Name reads storefront, with Cancel and Create.](../../../assets/docs/getting-started/3-new-space-light.webp)
![The New space dialog over the Get started checklist, whose engine step now has a green tick. Folder reads ~/code/storefront and Name reads storefront, with Cancel and Create.](../../../assets/docs/getting-started/3-new-space-dark.webp)

## 5. Pick the engine and model

The message box at the bottom shows the model, then the thinking level. Click the model to see every model of every
engine that's on, grouped under each engine's name. Picking a model picks its engine too. The default is fine for a
first message.

![The model menu open above the message box: Opus 5.5 is ticked under Claude Code, with Sonnet 5.5 and Haiku 5.5 below it. Beside the model are Medium and Mode.](../../../assets/docs/getting-started/4-model-light.webp)
![The model menu open above the message box: Opus 5.5 is ticked under Claude Code, with Sonnet 5.5 and Haiku 5.5 below it. Beside the model are Medium and Mode.](../../../assets/docs/getting-started/4-model-dark.webp)

## 6. Send a message

Type a message, such as "What does this project do?", and press **Enter**. Your message shows on the right, and the
reply streams in under it: a folded **Thought**, the reply's text, and a row for each tool the agent calls.

## 7. Approve the first card

When the agent wants to do something that needs your OK, such as running a command, its row reads **Waiting for
approval** and a card shows under it. The card's first line says what the agent wants to do and where, such as "Run
`ls -R` in storefront", and the line under it says why it asks. The space's dot in the sidebar turns amber, and the
Inbox icon at the top left counts it.

Click **Approve** to let it run, or **Deny** to refuse. As **Only this once** under the buttons says, **Approve**
allows just this request. From the keyboard, **⌘⇧↩︎** (**Ctrl+Shift+Enter** on Windows and Linux) jumps to the card and
focuses **Approve** without approving it; press **Enter** to approve. To let some things run without asking, see
[Permissions](/docs/permissions/).

![The agent's Bash row reads Waiting for approval. The card under it reads Run ls -R in storefront, then Commands like this ask first in this space, with Approve and Deny and Only this once under them.](../../../assets/docs/getting-started/5-approve-light.webp)
![The agent's Bash row reads Waiting for approval. The card under it reads Run ls -R in storefront, then Commands like this ask first in this space, with Approve and Deny and Only this once under them.](../../../assets/docs/getting-started/5-approve-dark.webp)

## 8. Read the reply

The turn finishes, its tool calls fold into one row (**3 steps**), and the reply stays. Click that row to see each
step. Type your next message whenever you like, even while a turn runs.

![The finished reply: a folded 3 steps row, then an answer describing the storefront project and its files.](../../../assets/docs/getting-started/6-reply-light.webp)
![The finished reply: a folded 3 steps row, then an answer describing the storefront project and its files.](../../../assets/docs/getting-started/6-reply-dark.webp)

## 9. Where to go next

- [Spaces, chats and Home](/docs/spaces/): the sidebar, context, the Inbox, and steering a running turn.
- [Permissions](/docs/permissions/): what agents may do without asking.
- [Engines](/docs/engines/): accounts, API keys and adding an ACP agent.
- [Extensions](/docs/extensions/): what ships with Kothar and what to turn on.

An empty chat and the Get started checklist show a row of the keys worth knowing. On Windows and Linux, read Ctrl for ⌘:

| Keys | What they do |
|---|---|
| **⌘P** | The command palette: any panel, setting or action, including panels whose icon is hidden, such as Activity |
| **⌘O** | Search your spaces and chats |
| **⌘N** | New space |
| **⌘⇧N**, **⌘⇧A**, **⌘⇧D** | Notes, Artifacts and Research, while their extensions are on |
| **⌘/** | Every shortcut, each one remappable |

The row reads your own keys, so a shortcut you change in **Settings → General → Shortcuts** shows as changed. Click a
hint to do the same as its keys. See [Search and commands](/docs/spaces/#search-and-commands).

When a new version is out, Kothar asks whether to install it, and installs it only if you click **Update**. If you
have v0.1.0, which came before that, download the newest release by hand once. Older versions are on
[GitHub Releases](https://github.com/billwang7599/kothar/releases).

## Run from source

To work on Kothar itself, [Contribute](/docs/contribute/) has the setup, the checks and how pull requests work.
