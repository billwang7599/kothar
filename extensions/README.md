# Core extensions

Each folder here is one extension that ships with Kothar. `<id>/index.ts` default-exports an `Extension` whose `id`
is the folder name, written only against the public [`@kothar/extension-api`](../packages/extension-api/README.md), the
same API community extensions use. The core loads them all at startup. The parts of Kothar (`alwaysOn`: Home, Skills, Plan, MCP
servers, Processes, Reconnect) are always on, with no switch; Memory and Browser have one; turn each of the others on or off, and
change any one's settings, where Settings shows it: Plan, Memory, Skills, MCP servers and Browser on pages of their
own under Features, the rest as sections of Agents (`placeOf` and `OWN_PAGES` in `packages/ui/src/settings/search.ts`). None is listed under
Installed in Settings, which lists only what's installed from the Marketplace, each on a page of its own. Switches and settings apply from the next message.

| Folder | Extension | What it does | On by default |
|---|---|---|---|
| `browser` | Browser | Agents browse in your own Chrome, with your logins, in the background: nothing comes forward and sites never prompt (`quiet.ts`); downloads land in the space's `downloads` folder. The Kothar Chrome extension (`browser/chrome-extension/`, written to `<main folder>/extensions/browser/chrome-extension/` for Chrome's Load unpacked) is the main way in, set up once, with one Kothar tab group. Chrome 144's remote debugging switch (`direct.ts`) is the fallback with no extension, but Chrome asks Allow each time it starts. Off until you connect Chrome once; then it works in every space | No |
| `home` | Home | The main chat beside your spaces: the user's assistant, who sees every space and makes new ones, and Kothar's help, reading `guide.md` (shipped beside it) when asked how Kothar works | Always on |
| `mcp` | MCP servers | Connects MCP servers (GitHub, Linear, Notion, a filesystem…) to every engine through Kothar, which keeps the keys and asks for each call | Always on |
| `memory` | Memory | Every chat remembers its whole conversation, as summaries an agent can zoom back into, and keeps what it learned (Learned) in every session | Yes |
| `plan` | Plan | A Plan first mode: the agent can only read until you approve its plan, then the Plan tab shows its progress and opens the full plan in a popup | Always on |
| `processes` | Processes | Dev servers, watchers and other long-running commands that keep going between messages | Always on |
| `reconnect` | Reconnect | When a turn ends because the connection dropped or the service was down, waits and carries the turn on; at a usage limit, pauses the chat and continues after the reset | Always on |
| `skills` | Skills | Agent Skills (a folder with a `SKILL.md`) on every engine | Always on |

## Extensions that left

These used to be here. They're community extensions now, each in its own MIT repo, installed from the Marketplace;
Kothar doesn't ship them. An older install that had one on is offered it once and keeps everything it saved
(`packages/core/src/moved-out.ts`). Home and Browser left too and came back: they're core again, above.

| Extension | Repo |
|---|---|
| Account switching (was Usage limits' switching) | [kothar-account-rotation](https://github.com/billwang7599/kothar-account-rotation) |
| Artifacts | [kothar-artifacts](https://github.com/billwang7599/kothar-artifacts) |
| Bookmarks | [kothar-bookmarks](https://github.com/billwang7599/kothar-bookmarks) |
| Git | [kothar-git](https://github.com/billwang7599/kothar-git) |
| Inspector | [kothar-inspector](https://github.com/billwang7599/kothar-inspector) |
| Notes | [kothar-notes](https://github.com/billwang7599/kothar-notes) |
| Podcast | [kothar-podcast](https://github.com/billwang7599/kothar-podcast) |
| Research | [kothar-deep-research](https://github.com/billwang7599/kothar-deep-research) |
| Second opinion | [kothar-second-opinion](https://github.com/billwang7599/kothar-second-opinion) |

Kothar's usage meter, `/usage` and its warnings are part of the core and the app, not an extension.

Each extension's settings, prompts and tool descriptions are listed, and editable, on its Settings page.

To change one or add one, see [Writing an extension](../CONTRIBUTING.md#writing-an-extension). Tests sit beside the
code (`*.test.ts`) and use the fake engine only.
