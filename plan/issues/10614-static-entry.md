---
id: 10614
title: Reuse the own data entry for a known realm constructor method
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
related: [10446, 10062, 10608]
assignee: "ttraenkler/codex-astra-static-entry"
---

## Implementation Plan

Use existing realm receiver evidence in IR member reads and share the
entry check with the runtime's array iteration guards. Avoid duplicate
lookups on a hit. Accept only the current own data entry of a known
constructor. Keep the existing read for accessors, deletion, shadowed
bindings, and unknown identity. Exercise argument side effects, reentry,
replacement, and both memory backends. Check for any other routes that
could replace a table before retaining an entry. Avoid a second method
dispatch or a second descriptor model. Compare all three js2 targets
from one IR against the unmodified upstream npm programs and controls.

## Implementation

- In dynamic-member-access.ts, choose the entry probe only for the
  intrinsic Array constructor and the exact isArray key. The pristine
  call path still lowers directly to the brand test. Forced misses
  bypass the optimization.
- Register the read in runtime-operations.ts, ordinary-object-callables.ts
  and contracts/manifest.ts. It can observe a write at every call.
- In native-realm-array-iteration.ts reserve a traced entry only for
  programs requesting it. In array-iteration-body.ts share the existing
  live data entry check with the Array iteration guards. A rehash moves
  the reference to the same entry. A deleted entry stays invalid after
  reinsertion. A getter, tombstone or multi-realm build uses normal Get.
  Read the current value before evaluating arguments. Retain all
  existing method identity, receiver and call checks.
- Independent review found no remaining correctness blocker. Strengthened
  the argument replacement regression to distinguish true from a truthy
  number. Tests also cover a getter reentering the read, growth, aliases,
  inherited replacements, null, proxies and the generated fallback.

## End-to-end evidence

[Upstream Acorn 8.19.2](https://github.com/js-runtimes/js-runtimes.github.io/blob/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench/programs/acorn.js)
parses its own source 20 times and counts nodes in each call. Apple M5 Max,
Node 25.7.0, Bun AOT 1.5.0. No profile. Each build prepared one IR for
all three targets. Native consumed the same optimized Linear bytes.
Timed the second full call in each fresh process, rotating order and
reversing direction. Both calls in all 314 processes passed the upstream
length and checksum check. This does not verify each intermediate AST.

Ten initial pairs saved 5.6% Native, 5.3% Linear and 6.0% WasmGC on
05c011eb7c. The reviewed build retained both Wasm files byte for byte
and the disassembled native text. Twelve confirmation pairs follow.
Times are median warm milliseconds. Savings are medians of paired
reductions against the base. Node took 168.5 ms, Bun AOT 139 ms.
A pre-existing test worker could overlap the start.

| Build | Native | Linear | WasmGC | Paired savings in target order |
|---|---:|---:|---:|---|
| 05c011eb7c | 244.5 | 284.5 | 395.5 | baseline |
| Identical copy | 240.5 | 287 | 396.5 | +0.82%, -0.92%, -0.40% |
| This change | 239 | 269.5 | 364.5 | 4.92%, 4.26%, 7.14% |
| #10335 and #10339 | 220.5 | 259.5 | 387.5 | 12.04%, 9.65%, 0.66% |
| All three | 204 | 243.5 | 368.5 | 17.65%, 13.74%, 6.96% |

Relative to the two earlier changes together, the additional read
saved 6.3%, 4.1% and 6.2% with 11, 10 and 11 wins out of 12.
Combined Native still took 1.214 times Node and 1.438 times Bun AOT.
This PR contains only the method read.

A separate instrumented Linear run counted 6,631,000 general reads at
this site across 40 parses before the change and zero after it. The
new probe ran 6,631,000 times. All brand checks remained. In ARM64
function 426 the direct call sites fell from 115 to 112. Its size grew
from 8,232 to 8,348 bytes with 151 to 153 stack references and 308 to
314 conditional branches. WasmGC grew 113 bytes and Linear 152.

## Local checks

123 passing tests across #10446, #10062, #10084 and #9022 on the two
memory backends. TS7, Prettier, Biome lint, compiler inventory and the
five source gates passed. The full compiler migration is incomplete.
