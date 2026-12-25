---
id: 9108
title: "IR path: SpeciesConstructor reads @@species by readProxySpecies instead of an inline copy"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
goal: ir-full-coverage
parent: 7354
depends_on: [9073]
related: [8684, 9046]
---

# IR path: one @@species read that answers a proxy

## Problem

`speciesConstructor` (`src/ir/program/dynamic-promise-capability.ts`) builds
`{ ...b, splitKinds: b.answeringProxies.splitKinds }` inline before it calls `readSpecies`. Issue 9073 added
`readProxySpecies` (`src/ir/program/dynamic-symbol.ts`), which is exactly that read. 9073 left this caller alone
because PR 8917 (issue 9046) was open and rewrote the file's imports. That PR has landed since (2026-12-24 18:28Z).

## Implementation Plan

- `speciesConstructor` calls `readProxySpecies(b, instr, ctor, intrinsic, …)`; the inline `answeringProxies` object
  and the `readSpecies` import of the file go.
- No other change: the emitted IR is the same, so the Wasm of every program stays byte-identical.

Acceptance:

- `tests/issue-8684-ir-promise-proxies.test.ts` passes; Wasm of a Promise species program (`Promise/prototype/then/ctor-custom.js`)
  and of a `RegExp`/`ArrayBuffer` species program is identical to main (sha256).
- Code quality: one spelling of the proxy-answering @@species read in `src/ir/`.
