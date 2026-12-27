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
- `engines [--json]` lists the engines this OS can have, installed and signed in as the running server sees them (it
  asks the core to detect again), or as this terminal finds them when the server is stopped. `engines install <id…>
  [--yes]` runs each engine maker's own install command (`Adapter.install`, the one Settings → Engines shows), printed in
  full and run only after a yes or `--yes`; never with sudo. An `npm install -g` whose global folder needs root goes into
  `~/.local` (`NPM_CONFIG_PREFIX`), whose `bin/` the server already looks in, as Claude Code's and Antigravity's own
  installers do. Then the running server detects engines again, so it finds the new one without a restart. Kothar ships
  no engine: each comes from its maker and stays current.

To try it: `npm run package:server`, copy `build/server/kothar-server-<version>.tar.gz` to the server, then
`sh install-server.sh --from kothar-server-<version>.tar.gz` (the script is in the tarball and in `scripts/`). It needs
Node.js 26, installs to `~/.local`, and runs as a systemd user service (Linux) or a launchd agent (macOS), with no sudo.
At the end, in a terminal, it lists the engines and asks which to install (Enter for none); `--engines claude-code,codex`
picks them for a script (`--engines none` for none). An engine that fails to install leaves the server installed and
says so.
`sh install-server.sh --uninstall` stops the service and removes the server, the `kothar` launcher and the service file;
the main folder (chats, settings, paired computers) stays, and it says where. On Linux without sudo, a bwrap 0.5.0 or
newer at `~/.local/bin/bwrap` gives the sandbox, and without `loginctl enable-linger` (root's to run) the server stops
when you log out.

Signing in works from another computer or a phone: Claude Code's sign-in gives a link and takes the code it shows, and
on a server Codex signs in by device code (`codex login --device-auth`): Kothar shows the page and the one-time code. A
ChatGPT account must have device code sign-in turned on first (ChatGPT → Settings → Security, or a workspace admin's
permissions); the sign-in says so.
