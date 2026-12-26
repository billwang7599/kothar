# @kothar/cli

The `kothar` command: drives a running Kothar (the desktop app or `npm run dev`) from a terminal or a script, over
the same WebSocket protocol the app's window uses. It finds the core through `cli.json` in Kothar's main folder, which a running core
writes with its port and a token of its own for the CLI.

`kothar space .` opens the folder you're in as a space in the Kothar window, like `code .`: it sends the core
`chat.show`, which the core passes to every open window, and the window selects the space and comes to the front.
`kothar new` always makes a new space.

It isn't in the DMG yet. From a clone, run `npm run kothar -- <command>`, or put it on your path with
`npm link -w @kothar/cli`. The commands and exit codes are in the
[CLI docs](https://kothar.sh/docs/cli/) ([source](../../website/src/content/docs/docs/cli.md)).

## kothar server

`kothar server …` runs Kothar on a computer you own for your other computers to use (the self-host track; nothing is
downloadable yet). `kothar server run` starts the core with its front door open; every other command asks that running
core over its socket, since it's the only writer of `devices.json`:

- `pair` prints a one-time code (10 minutes) for adding a computer over Tailscale. `pair --issue --json --name-stdin` is
  what the Mac app runs over SSH: it reads `{"name":"…"}` from stdin (at most 1 KB) and prints `{"token","deviceId"}`,
  the only place a device token is ever printed.
- `devices`, `revoke <id>`, `status`.
- `expose --tailscale [--port N]` / `unexpose` share or stop sharing the core with `tailscale serve`, and add or remove
  the address devices may come from. Without `--tailscale`, `expose` runs nothing.

To try it: `npm run package:server`, copy `build/server/kothar-server-<version>.tar.gz` to the server, then
`sh install-server.sh --from kothar-server-<version>.tar.gz` (the script is in the tarball and in `scripts/`). It needs
Node.js 26, installs to `~/.local`, and runs as a systemd user service (Linux) or a launchd agent (macOS), with no sudo.
`sh install-server.sh --uninstall` stops the service and removes the server, the `kothar` launcher and the service file;
the main folder (chats, settings, paired computers) stays, and it says where. On Linux without sudo, a bwrap 0.5.0 or
newer at `~/.local/bin/bwrap` gives the sandbox, and without `loginctl enable-linger` (root's to run) the server stops
when you log out.
