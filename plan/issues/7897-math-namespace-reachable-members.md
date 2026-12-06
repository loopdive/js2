---
id: 7897
title: "Native Math namespace: embed only the members a program can reach"
status: backlog
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: medium
reasoning_effort: high
task_type: implementation
area: codegen, stdlib
goal: ir-full-coverage
horizon: m
assignee: ttraenkler/T-main-red
related: [7895, 7566, 7665]
---

# #7897 — the native `Math` namespace carries every library body

## Problem

Measured for #7895 (sample corpus of `scripts/byte-diff-corpus.mts`, base main c4019762, 2026-12-06): 1366 of the
2226 binaries that compile embed all 21 `Math_*` library bodies, whether or not the program calls a `Math` member.
Example: `test262/test/annexB/built-ins/escape/to-string-observe.js` never names `Math`, and its 302 KB module
holds every body.

The chain: building the realm global object calls `appendStandaloneGlobalNamespaceSeeds`
(`src/codegen/standalone-global-object-carriers.ts`), which puts `Array`, `Object`, `JSON`, `Math`, `Proxy` and
`Reflect` on it. `builtin-ctor-own-props.ts` then defines every `CTOR_STATIC_METHODS` member of the namespace as a
real closure, and each `Math` closure emits its library body. A script-level `var` is enough to build the global
object.

Consequences: binary size for every such program, and every `Math` library port (#7566, #7665, #7895) changes the
bytes of all of them on the JS target (gc), not only of programs that call the ported member.

## Implementation Plan (not started)

A Wasm module cannot add a function at run time, so the bodies cannot be created lazily. The route is static:
build the `Math` namespace (or only its method closures) only when the program can reach it.

- **Predicate** — conservative, over the program scan that already exists; true when the program has any of:
  - the identifier `Math` (any read, including `typeof Math`);
  - direct or indirect `eval`, `Function`/`new Function`, or another dynamic-code provider;
  - `with`;
  - a computed or reflective read of the global object: `this[k]`, `globalThis[k]`, `self`/`window` aliases,
    `Object.getOwnPropertyNames`/`Object.keys`/`Reflect.ownKeys`/`Object.getOwnPropertyDescriptors` on it, `for-in`
    over it, spreading it, or passing it out where any of these can happen.
- **Gate** at `appendStandaloneGlobalNamespaceSeeds` for `Math` (later, the other five namespaces by the same
  predicate shape). When it is false, `Math` is not seeded, and neither are its closures.
- **Size** (an estimate from reading the code, not measured): about 100–200 lines plus tests.
- **Risk** — completeness. A path the predicate misses makes a program observe a missing `Math` property: a wrong
  answer, not a refusal. Each predicate arm needs a test that reaches `Math` that way.

## Acceptance criteria

- test262 on both targets (gc and standalone, and the Prepared IR lane): no pass → not-pass row.
- Byte A/B on the sample corpus: every changed binary listed, with the reason (expected: the same ~1366, smaller).
- Owner OK for the gc byte change before merge.
- Code quality per the IR rule: one predicate, no duplicate scan.
