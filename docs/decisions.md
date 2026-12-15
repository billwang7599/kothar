# Decisions

Short records of why things are the way they are. One line each; link to a plan or PR for the detail.

- **No core rewrite for now.** The backend stays TypeScript; we do not rewrite the core in Rust/C. The core's
  per-message work is already sub-millisecond and dwarfed by model/engine waits, so there's no CPU hot spot to chase.
  Revisit per [docs/plans/core-architecture.md](plans/core-architecture.md): move a piece to native only if it ever
  proves to be a real hot spot, and separately plan out-of-process extensions over a streaming protocol.
- **Memory points agents past summaries for exact details.** The zoom instructions say summary lines drop exact
  paths, numbers, names, wording and reasons, to zoom down to the message for them, and to say it isn't sure rather
  than answer from a summary; a zoom result holding a summary ends with the same pointer. It lives only in the fixed
  instructions and in zoom results, never in the memory view, so the cached view stays byte for byte the same.
- **The memory benchmark is public and lives in this repo.** [bench/](../bench/) replays recorded chats against
  plain Claude Code with Kothar's own memory code from the repo, so a change that makes memory dearer or forgetful shows
  up in review, and anyone can rerun it for free. It's its own npm project (not a workspace); its tests run in CI and
  never call a model. Results are published with where Kothar loses ([bench/RESULTS.md](../bench/RESULTS.md)).
