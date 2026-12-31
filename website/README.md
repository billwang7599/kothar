# Kothar website

The landing page (`/`) and the user docs (`/docs/`), built with [Astro](https://astro.build) and
[Starlight](https://starlight.astro.build) as plain static files. The code has no analytics or trackers, and the
Archivo and IBM Plex Mono fonts are bundled. Cloudflare can add its own Web Analytics script to every page from its
dashboard, so keep that off there. The code's only request to another site is the browser asking GitHub's public API for
the star count on the Star on GitHub buttons; if it fails, the buttons just show no count.

Two paths run server code (`worker/index.ts`); every other path is a static file, and `npm run dev` runs neither.
`run_worker_first` in `wrangler.jsonc` sends them to it.

`worker/download.ts`: `/download` (the Download buttons) redirects to the
newest release's DMG. It reads the version from where GitHub's `/releases/latest` redirects (no API, no token) and
keeps it for five minutes. If that fails it uses the last DMG it found, then the releases page.

`worker/marketplace.ts`: `/marketplace.json` hands the Kothar app its Marketplace catalog, with every release already
looked up. A scheduled job in [kothar-marketplace](https://github.com/billwang7599/kothar-marketplace) writes that file
to its `marketplace-file` branch, and this passes it on from there (no API, no token), kept for five minutes. If the
branch can't be read it gives the last good file, then a 503, and the app asks GitHub itself. A new listing never needs
a deploy.

This folder is its own npm project. It isn't one of the repo's workspaces, so the root `npm ci` and lint don't touch
it. The root typecheck and `npm test` do check `worker/` (it has its own `tsconfig.json`).

Contributor docs stay in the repo's `docs/` and `CONTRIBUTING.md`; the extension guide stays in
`extension-documentation/`. These pages are for people using Kothar.

## Work on it

```sh
cd website
npm ci
npm run dev       # http://localhost:4321, reloads as you edit
npm run build     # static site in dist/; fails on a broken internal link
npm run preview   # serve dist/
```

- Pages: `src/pages/index.astro` is the one page, features included. `src/pages/features.astro` only sends the old
  `/features/` address to `/#features`.
- Docs: `src/content/docs/docs/*.md`, one page per file. Add a new page to `sidebar` in `astro.config.mjs`.
- Design: the look, tokens, motion and copy rules are in [DESIGN.md](DESIGN.md). Read it before changing a page.
- Memory's cost numbers (homepage and Wiki): `src/data/memory-cost.json`, written by `scripts/memory-cost.mjs` from the
  replay in `bench/`. Never edit it by hand.
- Styles: `src/styles/site.css` for the homepage, `src/styles/theme.css` for the docs.
- Write only what's true on `main`. Words: Kothar, space, chat, subagent, extension, engine.

## Deploying (Cloudflare Workers)

The site is the Cloudflare Worker `kothar`, built by **Workers Builds** from `billwang7599/kothar` on every push. Its
build settings (Workers & Pages → kothar → Settings → Build):

| Setting | Value |
|---|---|
| Root directory | `website` |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` |
| Production branch | `main` |

The root directory matters: the repo root has no `build` script and needs Node 26, so a build from there fails.
`wrangler deploy` finds the Astro build in `dist/` and serves it as static assets; no adapter or server code is needed.
Pull requests run the same build as a check (Workers Builds).

Domains: `kothar.sh` and `www.kothar.sh` are custom domains under Workers & Pages → kothar → Domains & Routes, with the
DNS on Cloudflare. `site` in `astro.config.mjs` is `https://kothar.sh`; canonical links and the sitemap use it, so
change it if the domain ever changes.
