# Sharing an MCP server

An MCP server doesn't need a whole extension to be shared. A **server-only entry** is one short file, `server.json`,
with no code: the server's name, what it runs or where it is, and how you sign in. Kothar lists it in the
Marketplace's **MCP servers** category, beside the servers that come with Kothar, and adds it like one of those: it
asks for the sign-in, the server starts off, and you turn it on.

There are three ways to get an MCP server in Kothar:

| Way | Who decides what's in it |
|---|---|
| **The servers that come with Kothar** (GitHub, Linear, Notion…) | Kothar's maintainers, checked by hand |
| **Your own**, with **Add your own server** | You, on your own Mac; nothing is shared |
| **Community servers**, shared as server-only entries | Their authors, after Marketplace review |

## The file

A server that runs on your Mac names a command:

```json title="server.json"
{
  "id": "weather-now",
  "name": "Weather Now",
  "version": "1.0.0",
  "author": "ada",
  "description": "Current weather and forecasts for any city.",
  "server": {
    "command": "npx",
    "args": ["-y", "weather-now-mcp"],
    "env": { "UNITS": "metric" }
  },
  "signIn": { "kind": "apiKey", "label": "API key", "env": "WEATHER_API_KEY", "help": "Make one at weather-now.example/keys." },
  "docs": "https://github.com/ada/weather-now-mcp"
}
```

A server on the internet names its address:

```json title="server.json"
{
  "id": "acme-tickets",
  "name": "Acme Tickets",
  "version": "1.0.0",
  "author": "Acme",
  "description": "Find, open and update tickets in Acme.",
  "server": { "url": "https://mcp.acme.example/mcp" },
  "signIn": { "kind": "oauth" }
}
```

| Field | Rule |
|---|---|
| `id` | Lowercase letters, digits and dashes. Unique in the catalog among MCP servers. |
| `name` | Up to 40 characters. |
| `version` | `1.2.3`. |
| `author` | Up to 60 characters. |
| `description` | One line, up to 200 characters. |
| `server` | A command or an address, below. |
| `signIn` | How you sign in, below. |
| `docs` | Optional: an `https` page about the server. |

**`server`** is one of:

- `{ "command", "args"?, "env"?, "folders"? }`: what to run. `command` is one word (`npx`, `uvx`, `docker`, a path);
  its words go in `args`. `env` holds plain settings only, never a key. `folders: true` asks whoever adds it to pick
  folders, which go after `args` (as a file server needs).
- `{ "url", "transport"? }`: an `https` address. `transport` is `http` (the default) or `sse`.

**`signIn`** is one of:

- `{ "kind": "none" }`: nothing to sign in to.
- `{ "kind": "apiKey", "label", "env" | "header", "prefix"?, "help"? }`: a key the user types when they add it.
  `label` names it ("API key", "Access token"). A command gets it in the environment variable `env`; an address in the
  header `header`, after `prefix` (such as `"Bearer "`). `help` says where to get one, in a line.
- `{ "kind": "oauth" }`: the user signs in in their browser. An address only.

Kothar rejects a file with any other field, a missing one, or a value that breaks a rule, and says which. Keys are
never in the file: they go in Kothar's secrets file on each user's Mac, and only to the server.

## Share a server you added

Any server you added yourself has **Share…** in its **⋯** menu (in the MCP servers category, or Settings → MCP
servers). Say what it does and who's sharing it, and **Make file** writes its `server.json`:

- Saved keys and tokens, environment values and headers that look like keys, and arguments that carry one are left
  out. One key becomes the file's sign-in field, so whoever adds the server types their own.
- Folders on your Mac are left out too, and the file asks whoever adds it to pick their own.
- It says what it left out. Read the file before you share it.

**Save server.json** or **Copy** it. Making it sends nothing anywhere. Someone can paste the file straight into
**Add your own server**; to list it for everyone, publish it as below.

## Publish it

1. Put `server.json` in a public GitHub repo of yours (the server's own repo is fine) and publish a release with
   `server.json` as an asset. Kothar reads your **latest** release, as it does for an extension.
2. Open a pull request on [kothar-marketplace](https://github.com/billwang7599/kothar-marketplace) that adds one entry
   to `catalog.json`:

   ```json
   {
     "id": "weather-now",
     "kind": "tool",
     "name": "Weather Now",
     "author": "ada",
     "description": "Current weather and forecasts for any city.",
     "repo": "ada/weather-now-mcp"
   }
   ```

   `id` is your file's `id`. The other fields follow [Publishing](publishing.md#2-list-it-in-the-marketplace).
3. A maintainer reviews it: what the command runs, or where the address goes, and that the sign-in is right.

To update it, publish a new release with a higher `version`. People who already added the server keep what they
added.

## Servers that come with Kothar

If your server is the same as one that comes with Kothar (the same address, or the same command and package, whatever
its version), the Marketplace shows it once: Kothar's own, marked **Included**. There's nothing to add twice.
