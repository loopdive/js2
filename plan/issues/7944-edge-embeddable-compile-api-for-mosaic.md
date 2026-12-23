---
id: 7944
title: "Embeddable compile API for edge hosts: compile TS modules to Wasm inside a Cloudflare Worker (Mosaic file registry)"
status: backlog
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: medium
horizon: l
feasibility: medium
reasoning_effort: high
task_type: investigation
area: tooling
language_feature: n/a
goal: platform
parent: 7936
related: [640, 642, 1581]
---

# #7944 — js2 as a compile step of the Mosaic file registry

## Why

Mosaic combines a versioned file server (`loopdive/file-registry`, a
Cloudflare Worker), an HTML editor and a web component format, so people can
build apps together and live edit them in the browser. The registry already
transpiles `.ts` to `.js` on request with the TypeScript compiler API and
Terser (`src/handlers/transpileTypescript.ts` there). A shared module could
just as well be served as a standalone `.wasm` with a generated JS glue, which
is the use case js2 is built for: sandboxed, host-free modules with no ambient
authority.

Nothing in js2 targets that host today. #642 (Deno/Cloudflare loader plugins)
and #640 (WASI HTTP handler) are related but about running output, not running
the compiler on the edge.

## Questions to answer

1. **Size.** Workers allow 10 MB compressed per script (paid plan; verify the
   current limit). The compiler bundle plus the TypeScript lib is far above
   that. Which parts are needed to compile one module with
   `--target standalone`?
2. **Node dependencies in the compile path.** `src/compiler.ts`,
   `src/checker/index.ts`, `src/emit/binary.ts`, `src/env.ts`,
   `src/import-resolver.ts` import `node:*` modules. Which are required, and
   which can take an injected file system / resolver (the playground already
   stubs `node:fs`, `node:os`, `node:module`)?
3. **CPU time.** A small WASI program takes several seconds through `tsx` on
   this container (cold). What does a warm, bundled compile of a 200-line
   module cost? Workers cap CPU time per request.
4. **Caching.** The registry stores versioned files; the compile result can be
   cached under the content hash plus compiler version (the bundle manifest
   already has a cache key).
5. **Alternative.** If in-Worker compilation is out of reach, compile at
   upload time in a separate service or in CI, and have the registry only
   store and serve the artefact.

## Deliverable

A short design note in this issue answering 1 to 5 with measurements (source
and date for each figure), and either an implementation plan for a
`compileModule(source, { target: "standalone" })` entry point with no `node:`
imports, or the reason to compile outside the Worker.
