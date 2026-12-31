---
id: 10650
title: "Benchmark TypeScript 5.9.3 type checking and emit on native LLVM"
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10549]
---

## Problem

The npm compatibility row uses a short single-file transpile. Build 418 ran the
full checker and emitted JavaScript with TypeScript 5.9.3. Repeating that
experiment currently needs an archived module graph and private scripts.
A warm score on one workload says little about the other.

## Implementation plan

Under `benchmarks/typescript-check-emit/`, pin the upstream workload and the
digest of its answer. Use one `entry.mjs`, the normal package resolver, a
separate Prepared compiler process and the native automatic training API.
Build the untrained control from the same translation units and cold objects.
Keep large builds manual. Add a tiny native fixture to exercise the pair.
Use fresh processes in balanced order with Node and a compiled Bun executable.
Keep raw first calls, warm samples, process time, peak RSS, build stages,
artifact sizes and hashes alongside paired speed ratios. Document commands
and how to compare checkouts. Leave the npm compatibility row unchanged.

## Acceptance

- Node computes 40 diagnostic records, returns their count and endpoints plus
  the complete emitted JavaScript, and matches the archived answer.
- A different emitted character, a broken executable or a partial group fails.
- Exercise both LLVM modes without compiling TypeScript during ordinary tests.
- A benchmark result requires the real compiler graph and both native outputs.

## Result

The [manual benchmark](../../benchmarks/typescript-check-emit/README.md)
builds the untrained control in the same folder as the instrumented build,
using the original LLVM files and large-function objects. It refuses to
compare different toolchains, settings or benchmark sources. No cached
compiler graph or generated binary is needed.

Seven tests passed on Node 25.9.0. The installed TypeScript 5.9.3 resolved
to a 29-file graph. The original 21,738 code units matched on Node and
ordinary Bun 1.3.14. A small fixture passed the linear module checks and
both LLVM builds on Apple M4 with clang 22.1.8. The full native TypeScript
build and paired Bun AOT measurements remain a separate manual run.
