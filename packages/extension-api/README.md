# @kothar/extension-api

The public types for writing a Kothar extension: `Extension`, `ExtensionHost`, the settings, panels and tools an
extension declares, and the common event stream every engine's adapter speaks (`EngineEvent`). `index.ts` is types
only, with no runtime code, and MIT licensed ([LICENSE](LICENSE)) so your extension can use any licence.

[`protocol.ts`](protocol.ts) (`@kothar/extension-api/protocol`) is the wire protocol for extensions that will run in a
process of their own: message types, the host and hook tables and a small validator, with no imports.
[`rpc.ts`](rpc.ts) (`/rpc`) is one end of a connection over any line transport, and [`runner.ts`](runner.ts)
(`/runner`) serves an extension's default export over it, with a `host` of the same shape.
[`node-runner.ts`](node-runner.ts) (`/node-runner`, the one file here that uses Node's APIs) is an extension's own
process: it loads its main.mjs and serves it on the local socket Kothar made for it. Kothar uses them only when
`KOTHAR_EXTENSION_RPC=1`; see [docs/extension-protocol.md](../../docs/extension-protocol.md).

Every built-in extension in [`extensions/`](../../extensions/README.md) is written against this file alone, and so is
every community extension.

## Using it

It isn't published to npm yet. Community extensions copy [`index.ts`](index.ts) into their own repo; the template
[kothar-sample-extension](https://github.com/billwang7599/kothar-sample-extension) does that for you. Inside this repo, import it as
`@kothar/extension-api` (it's an npm workspace).

```ts
import type { Extension } from '@kothar/extension-api'

const hello: Extension = {
  id: 'hello',
  name: 'Hello',
  description: 'Says hello.',
  enabledByDefault: true,
  // settings, tools, panels, event handlers…
}

export default hello
```

The [extension documentation](../../extension-documentation/index.md) has a quick start, the anatomy of an extension
and the full reference.

## Changing it

The API changes only in small, generic steps, each in its own PR with the core change behind it, and
[`extension-documentation/reference/`](../../extension-documentation/reference/) updated to match. See
[Writing an extension](../../CONTRIBUTING.md#writing-an-extension).
