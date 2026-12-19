---
title: Research
description: Turn a question into a cited report, with subagents that search and read the web.
---

**Research** is a community extension with [its own repo](https://github.com/billwang7599/kothar-deep-research), MIT licensed.
Install it from the Marketplace (⌘⇧X), then **Turn on…** and restart Kothar. It turns a question into a cited report: a plan you approve,
subagents that search and read the web, and only claims backed by a quote found on their page.

## Start one

- Turn on **Research** in the message box's mode menu and send your question, or
- open the **Research** launcher (⌘⇧D) and click **New research**, or
- ask an agent; it can start one with its `deep_research` tool.

The launcher opens on this space's research and reads a finished report in place. A failed or stopped run has
**Run again**.

## Settings

Research's page in **Settings**, under **Installed**, once it's installed:

- **Default depth:** **Quick** (about 3 sub-questions, no follow-up), **Standard** (4 to 6, one follow-up round) or
  **Thorough** (6 to 8, two rounds). New installs start at Quick, the cheapest: every subagent is a session on your own
  login.
- **Ask before starting research:** shows the plan and waits for **Start** before any subagent runs. On by default.
- **Subagents per research** and **Sources per research:** lower the depth's limits. Empty uses each depth's own.
- **Subagents use:** which model list in **Settings → Engines → Models** research subagents run on. **Searching
  models** by default.
- **Show research subagents' reports in the chat:** off by default, so only the final report shows.
