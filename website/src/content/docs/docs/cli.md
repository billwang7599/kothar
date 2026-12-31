---
title: Command line
description: Drive a running Kothar from a terminal or a script with the kothar CLI.
---

`kothar` drives a running Kothar (the app, or `npm run dev`) from a terminal or a script.

It isn't in the DMG yet. Run it from a clone of the repo with `npm run kothar -- <command>`, or put it on your path
with `npm link -w @kothar/cli`.

## Commands

```sh
kothar list                          # spaces and their subagents, with status (--json for scripts)
kothar space .                       # open this folder's space in the window, like code .
                                     # (makes it the first time)
kothar new ~/code/app --name App     # make a new space on a folder; prints its id
kothar send App "fix the failing test" --wait
                                     # stream the reply; exit when the turn ends
kothar status App                    # status, engine, model, queue, what it's waiting for
kothar read App --last 5             # the latest messages (--tools adds tool calls)
kothar stop App                      # stop the running turn
kothar approve App                   # approve the permission request it's waiting on
kothar deny App                      # or deny it
```

Name a chat by its id, the start of its id, or a space's name. `home` also works for **General**, which was
the Home chat before.

If Kothar isn't open, every command says so and stops. Open Kothar first.

## kothar space

`kothar space [folder]` works like `code .`: run it in a project's folder and that folder's space opens in the Kothar
window, which comes to the front. Leave out the folder to use the one you're in.

- If a space already has the folder (and isn't archived), that space opens. You never get a second one.
- Otherwise Kothar makes one, named after the folder. `--name` and `--engine` set its name and engine; they only apply
  when a new space is made.
- It prints the space's name and id, or JSON with `--json` (`created` says whether it's new).

`kothar new` always makes a new space, even on a folder that already has one, and doesn't bring the window up.

## send --wait

`send --wait` streams the reply and exits when the turn ends:

| Exit code | Meaning |
|---|---|
| `0` | The turn ended. |
| `1` | The turn failed. |
| `3` | It stopped at a permission request or a question. The chat keeps waiting for `approve`, `deny` or the app. |
| `4` | `--timeout` ran out. |

`--approve` approves every request during the wait. Leave it off unless you'd have clicked **Approve** on all of them
anyway. Ctrl+C stops waiting but leaves the turn running.
