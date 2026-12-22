---
id: 8432
title: "buildTargetTaggedTry drops its catchAll argument"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: low
task_type: refactor
area: codegen, runtime
language_feature: compiler-internals
es_edition: n/a
goal: ir-full-coverage
related: [6979, 8417]
origin: "Review of #8417"
---

# #8432 — `buildTargetTaggedTry` drops its `catchAll` argument

## Problem

`buildTargetTaggedTry` (`src/wasm/physical/exception-control.ts`) declares `catchAll`, but its body ignores it since the
JS-host arm left with #6979. Callers still build the catch-all bodies: `src/runtime/wasmgc/async/frame-engine.ts`
(`hostGetCaughtIdx`), `src/codegen/{expressions,generators-native,class-bodies,literals,closures,async-frame}.ts` and
`src/codegen/statements/nested-declarations.ts`.

## Implementation Plan

- Remove the parameter from both overloads; one generic signature is enough then.
- Remove the bodies the callers build for it, and `hostGetCaughtIdx` and `getCaughtExnIdx` with their last readers.
- Reuses: nothing new. Removes: the second overload and about 80 lines of code that has no effect.

### Acceptance

- Output is byte-identical: `scripts/prepared-byte-identity.mts` and `scripts/prove-emit-identity.mjs check`.
- Code quality: no caller passes an argument that is ignored.
