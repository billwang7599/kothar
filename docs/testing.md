# Testing

The rules every test follows and the checks beyond `npm test`. The short list is in
[CONTRIBUTING.md](../CONTRIBUTING.md#checks); speed has its own page, [performance.md](performance.md).

## Fakes, never real engines

Tests never call real models or engines. Use the fake adapter (`packages/core/src/adapters/fake.ts`) and the fake
machine (`adapters/test-machine.ts`). Adapter tests replay real output recorded once into
`adapters/fixtures/<engine>/*.jsonl` (see `pi.test.ts`). UI tests run in jsdom, as `*.test.tsx` beside the components.

## No fixed sleeps

Wait for the thing itself (an awaited event, a child's "ready" line, `until()` from `@kothar/core/test-wait`,
`vi.waitFor()` in the UI) or use fake timers. `npm run check:test-waits` (`scripts/check-test-waits.mjs`) rejects new
sleeps; a test that truly needs the clock (a real kill grace, "nothing happens for a while") says why with
`// real-time: <why>` on or above that line. Older sleeps are counted per file in the script.

## Any order

CI runs the suite a second time shuffled, with a new seed each run, and prints it. To replay a failure:

```sh
npx vitest run --sequence.shuffle --sequence.seed=<seed>
```

A test that leaves shared state behind (a module-level store, a timer, `localStorage`) resets it in `afterEach`.

## Outside a sandbox

About 19 core tests apply the macOS sandbox, run `ps` or write `/tmp`, so they need to run outside a sandbox. Inside
one, such as when a Kothar agent runs them, `needs()` in `packages/core/src/test-env.ts` skips them with a reason; on
CI they fail instead of skipping.

## Memory's budget

`extensions/memory/budget.test.ts` replays a fixed 400-turn chat and checks the view's size per turn and in total, and
that early facts stay in view or one zoom away. If a change trips it, memory got worse; raise a limit only on purpose.
Comparisons with plain Claude Code, with real summaries, live in [bench/](../bench/).

## No new effects

Lint rejects new `useEffect` and `useLayoutEffect` in the UI; the older ones are grandfathered and counted by
`effects-baseline.test.ts`. Derive values during render, do work in event handlers, use keys and ref callbacks, and
`useSyncExternalStore` for subscriptions.

## Accessibility

`bench/a11y/check.ts`, CI's **a11y** job, opens every main surface in headless Chromium (setup, a space, a streamed
reply, plan card, subagent, ⌘O, ⌘P, ⌘K, Settings, Marketplace and its install confirm, Memory, Home, dialogs, toasts,
tooltips), light and dark, and runs axe-core on each. Then it walks the keyboard paths: Tab stays in each popup, Esc
closes it from any button, focus goes back, and focus shows on every Tab stop. Any new violation fails; known ones are
listed in its `KNOWN` with why. axe is loaded into the page by the check, never bundled.

Contrast is read by `bench/a11y/contrast.ts`. Where axe can't tell a text's background (a gradient, a sliding highlight, a
see-through layer), the text is measured from a screenshot instead of being passed over, and each run plants two faint
texts and fails if either gets through. The number of texts measured is printed beside each surface.

```sh
npm run a11y:check                     # add -- --shots <folder> for a screenshot of each surface, --theme glass for another theme
```

## Text that fits

UI text goes through parts that can't overflow ([packages/ui/DESIGN.md](../packages/ui/DESIGN.md#text-that-always-fits)).
`text-fit.test.ts`, in `npm test`, rejects new hand-written `truncate`, `whitespace-nowrap` and `min-w-0` on text; older
ones are counted per file. `scripts/check-squeeze.mjs` looks at the result in a real browser, and CI's **a11y** job runs its
Settings part: every Settings page with long names at four widths, token counts on and off, folds shut and open, and About
you's save status, which may not move the page.

```sh
npm run build -w @kothar/ui
node scripts/check-squeeze.mjs packages/ui/dist /tmp/shots --only settings,status   # or views; --browser webkit
```

## Scrolling

Two checks run by hand on kothar-ci in a real browser; Playwright isn't a repo dependency, so each file's header says
how to run it. Run both after any change to the chat's scrolling.

- `scripts/check-scroll-erratic.mjs` scrolls a long chat the way people do (flicks, pauses, reversals, keys, a resize)
  and fails if the view moves by itself or shows loading or blank space after a pause.
- `scripts/check-scroll-up.mjs` scrolls up every way a person can while a reply streams and fails if the line being
  read moves.

`scripts/check-scrollbars.mjs` checks the bars themselves in Chromium, WebKit and Firefox, by their pixels: none at rest
or for a scroll Kothar makes, the scrolled box's alone while the user scrolls, kept while held or pointed at, and nothing
moved. Run it after a change to `scrollbars.ts` or to a scrollbar's style, on its own: a busy machine reads the bars late.

## Jobs on kothar-ci

A job on kothar-ci cleans up after itself (`scripts/ci-job.mjs`). Copy the code into
`node scripts/ci-job.mjs path <job>`'s folder (`~/jobs/<job>/repo`), wrap each command in
`node scripts/ci-job.mjs run <job> -- <command>` (its temp files land in the job folder, and whatever it leaves
running is stopped when it ends), and finish with `node scripts/ci-job.mjs end <job>`. A daily sweep there ends jobs
idle for a day and clears old temp files, but never deletes a git checkout with unsaved work or a job with a `KEEP` file.
