# FAQ and troubleshooting

## My extension is on, but nothing happens

- Is the **Community extensions** switch on, in **Settings → Marketplace**? While it's off, no community extension
  runs.
- Does the row say **Starts when Kothar restarts**? An extension with a chat of its own starts only then, and so does one
  whose last version didn't stop cleanly. Others start as you turn them on.
- Does the extension's row show **Couldn't load**? It says why. See below.
- Is your hook in the right place? For example, `tools` only reach engines that take MCP servers (Claude Code, Codex and OpenCode),
  and `onPermissionRequested` never fires for an engine that doesn't ask.

## "Couldn't load" errors

| Error | Fix |
|---|---|
| main.mjs has no default export | `export default` your extension object. |
| its id "…" is not its manifest's "…" | Make the extension object's `id` match `manifest.json`. |
| "enabled" is not a setting key | Rename that setting. |
| it uses "…" without listing it in its manifest | Add the value to `uses` in `manifest.json`, or remove the field. |
| it imports …, which its main.mjs doesn't bundle | Bundle your npm packages into `main.mjs` (the template's `npm run build` does). |
| its tool or chat "…" is already taken | Rename the tool or chat id; another extension has it. |

## "can't use host.… : its manifest doesn't list …"

The extension called a host method its manifest didn't list. Add the value the error names to `uses`. See
[The manifest and uses](reference/manifest.md).

## Install from folder says "has no main.mjs. Build the extension first."

Run `npm run build` in your extension's folder, then try again.

## I changed my extension, but Kothar runs the old one

Build again, press **Reinstall** on its Marketplace entry, and turn it on again: its files changed, so Kothar asks. The
new version starts at once if yours [can be updated while Kothar runs](reference/events.md#updating-without-a-restart-busy);
otherwise restart Kothar. Installing copies the files; Kothar doesn't watch your folder.

## A hook throws. Does that break the chat?

No. Kothar shows the error as "Extension name: message" and carries on. A transform that throws leaves the text as it
was. A tool that throws sends the error to the agent as a failed tool call. A tool whose `offered` throws or is missing
is left out, and Kothar says so once.

## Can I keep data between restarts?

Yes. Use [`host.storage`](reference/host.md#storage). Files go in `extensions/<id>/` in Kothar's main folder and stay even
when the extension is uninstalled. Data that belongs to one space goes in the space's own folder instead, with
`host.chatStorage(spaceId)`, so it's deleted with the space. That needs `chatFiles` in the manifest's `uses`.

## Can my extension use npm packages?

Yes, if you bundle them into `main.mjs`. Kothar installs nothing for an extension. `main.mjs` may import only Node's
built-in modules.

## Can an extension change how the agent works inside a turn?

No. Extensions work only through what every engine shares: sessions, prompts, streamed events, permission requests, and
what each session gets at its start. See the [Introduction](introduction.md#what-extensions-cant-do).

## Can an extension add a subagent under a space?

Yes. `host.createChat` with `parentId` makes a subagent, just as `spawn_subagent` does. Subagents are part of Kothar, so it
needs no other extension. It counts toward the user's limit in Settings → Agents → Subagents, and one over it waits for a slot. See
[Child chats](reference/host.md#start-a-subagent).

## GitHub says the request limit is used up

Kothar normally reads the Marketplace from kothar.sh. When it can't, or `KOTHAR_MARKETPLACE_URL` is set, it asks GitHub
about releases without a token, which allows 60 requests an hour. Set `KOTHAR_GITHUB_TOKEN` to a
GitHub token before starting Kothar to lift it.

## Is my extension safe to install?

Read [The risks](using-extensions.md#the-risks). In short: Kothar holds an extension to what its manifest lists through
the extension API, but can't stop it from using Node's own APIs. Install only extensions you trust, and read **See
changes** before you update. An update runs only as exactly the version you
confirmed; anything else stays off until you turn it on again.

## My extension was written when extensions were called mods

It still loads: the default export has the same fields and `manifest.json` the same keys. Two things changed. The API
package is now `@kothar/extension-api` (it was `@kothar/mod-api`), and its types are named `Extension`, `ExtensionHost`,
`ExtensionContext` and so on; the old names (`Mod`, `ModHost`, `ModContext`, …) are gone, so rename them to type-check
against the new package. And `ChatDetail` carries the owning extension under `extension` only, no longer `mod`. The API
is types only, so a built `main.mjs` never imports either package.

Marketplace catalogs may still give an extension's `kind` as `"mod"`; Kothar reads it as `"extension"`. Settings, data
and installs saved under the old names were moved over by Kothar before its first release.
