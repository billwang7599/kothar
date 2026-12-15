# Decisions

Short records of why things are the way they are. One line each; link to a plan or PR for the detail.

- **No core rewrite for now.** The backend stays TypeScript; we do not rewrite the core in Rust/C. The core's
  per-message work is already sub-millisecond and dwarfed by model/engine waits, so there's no CPU hot spot to chase.
  Revisit per [docs/plans/core-architecture.md](plans/core-architecture.md): move a piece to native only if it ever
  proves to be a real hot spot, and separately plan out-of-process extensions over a streaming protocol.
