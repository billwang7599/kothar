---
title: Kothar extension documentation
description: How to use, build and publish extensions and themes for Kothar.
---

# Kothar extension documentation

Kothar is a desktop app for running coding agents. You bring the engines (Claude Code, pi and others), and Kothar
gives you one place to drive them all. A small core does the driving. Extensions add the rest.

An **extension** is written once and works with every engine Kothar drives. It can add panels and commands, give agents
tools and MCP servers, add to their instructions, watch chats as they run, answer permission requests and rewrite
messages.

## Start here

- **New to extensions?** Read the [Introduction](introduction.md).
- **Want to install one?** See [Using extensions](using-extensions.md).
- **Want to build one?** Follow the [Quick start](quick-start.md), then read [Extension anatomy](anatomy.md).
- **Building on another extension?** See [Working with other extensions](working-together.md) and
  [Depending on other extensions](reference/dependencies.md).
- **Want to see real ones?** [Examples](examples.md) walks through four built-in extensions, from a one-hook
  extension to a relay.
- **Looking something up?** The [API reference](reference/extension.md) covers every field, hook and host call.
- **Ready to share it?** See [Publishing](publishing.md).
- **Making a theme?** Themes are colour files, not code. See [Themes](themes.md).

These pages are also the Build section of the [wiki](https://kothar.sh/docs/writing-an-extension/), where search
covers them. Every page is listed in order in the [contents](SUMMARY.md). To work on Kothar itself, see
[Contributing](../CONTRIBUTING.md).

The extension API is [MIT licensed](https://github.com/billwang7599/kothar/blob/main/packages/extension-api/LICENSE), so
your extensions can use any licence you like.
