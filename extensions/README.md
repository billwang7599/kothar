# Built-in extensions

Each folder here is one extension that ships with Kothar. `<id>/index.ts` default-exports an `Extension` whose `id`
is the folder name, written only against the public [`@kothar/extension-api`](../packages/extension-api/README.md), the
same API community extensions use. The core loads them all at startup. The parts of Kothar (`alwaysOn`: Home, Skills, Plan,
Usage limits, MCP servers, Processes, Reconnect) are always on, with no switch; turn each of the others on or off, and
change any one's settings, on its page in Settings. Switches and settings apply from the next message.

| Folder | Extension | What it does | On by default |
|---|---|---|---|
| `home` | Home | The main chat beside your spaces: an assistant that can list, read and message every space, and make new ones | Always on |
| `artifacts` | Artifacts | Pages, small apps, React components, SVGs, diagrams and documents agents make, kept per space with every version, run in an offline sandbox (library: ⌘⇧A) | Yes |
| `bookmarks` | Bookmarks | Places in a chat to jump back to: the bookmark beside a message's Copy, listed under the bookmark in the chat's header. Never sent to agents | Yes |
| `browser` | Browser | Agents browse in your own Chrome, with your logins, through the Kothar Chrome extension (`browser/chrome-extension/`) | Yes |
| `deep-research` | Research | Long, multi-source research that ends in a cited report, every claim backed by a quote from its page | Yes |
| `git` | Git | A Changes tab: each checkout's branch, its changed files and diffs, and its pull request if `gh` is signed in; a pop-out view where you comment on diff lines and send them all to the agent. Bundled from [kothar-git](https://github.com/billwang7599/kothar-git) | Yes |
| `inspector` | Inspector | What Kothar sent the engine each turn, folded under your message, and an Activity tab of what Kothar and extensions did on their own | Yes |
| `mcp` | MCP servers | Connects MCP servers (GitHub, Linear, Notion, a filesystem…) to every engine through Kothar, which keeps the keys and asks for each call | Always on |
| `memory` | Memory | Every chat remembers its whole conversation, as summaries an agent can zoom back into, and keeps what it learned (Learned) in every session | Yes |
| `notes` | Notes | Markdown notes, each shared with every space, some or none, in a popup (⌘⇧N) with search, pins, tags and `[[links]]`; agents use them only through tools. Bundled from [kothar-notes](https://github.com/billwang7599/kothar-notes) | Yes |
| `plan` | Plan | A Plan first mode: the agent can only read until you approve its plan, then the Plan tab shows its progress and opens the full plan in a popup | Always on |
| `podcast` | Podcast | A research report as a short podcast of two hosts talking it through: your engine writes the script, a voice on your Mac reads it (Kokoro, downloaded the first time, or the Mac's own), and it plays beside the chat with its transcript | No |
| `processes` | Processes | Dev servers, watchers and other long-running commands that keep going between messages | Always on |
| `reconnect` | Reconnect | When a turn ends because the connection dropped or the service was down, waits and carries the turn on | Always on |
| `skills` | Skills | Agent Skills (a folder with a `SKILL.md`) on every engine | Always on |
| `second-opinion` | Second opinion | A read-only reviewer on a different engine checks a finished change or answer and reports back as a subagent; its models are the Review list in Settings → Models | No |
| `account-rotation` | Usage limits | With **Switch automatically** on (off by default), at a usage limit switches to the next saved account, then to the next model in the list on another engine, and carries on | Always on |

## Bundled community extensions

`git` and `notes` aren't source here. Each is a community extension with its own MIT repo,
[kothar-git](https://github.com/billwang7599/kothar-git) and [kothar-notes](https://github.com/billwang7599/kothar-notes),
where its code and tests live. Kothar carries one pinned release of each: the folder holds that release's
`manifest.json` and `main.mjs`, unchanged, and
[`bundled.json`](bundled.json) pins each by tag and sha256. The core loads them like the others, so they're on for new
installs, and holds each to its manifest's `uses` as it holds any community extension. To ship a new release, pin it with
`node scripts/bundled-extensions.mjs pin <id> <owner/repo> <tag>`; `npm run check:bundled` fails on files that aren't
the pinned release.

Each extension's settings, prompts and tool descriptions are listed, and editable, on its Settings page.

To change one or add one, see [Writing an extension](../CONTRIBUTING.md#writing-an-extension). Tests sit beside the
code (`*.test.ts`) and use the fake engine only.
