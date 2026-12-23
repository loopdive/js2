---
id: 8560
title: "A push that the program puts on Array.prototype is ignored"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: m
feasibility: medium
task_type: bugfix
area: codegen
goal: spec-completeness
related: [4160, 3760, 1719]
---

# A push that the program puts on Array.prototype is ignored

Measured on main 6609241946 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

```ts
const P: any = Array.prototype;
P.push = function () { return 77; };
const a: number[] = [1];
a.push(3) * 10 + a.length;                                    // JS: 771, ordinary and legacy 22
```

The compiler calls its own `push`. The same happens with `(Array.prototype as any).push = …`, and on an array declared as
`any`. Prepared is right. Accessors for an index on `Array.prototype` are #4160.

Other built-in methods have not been tried.

## Implementation Plan

`sourceMayPatchPrototype(file, "Array")` in `src/shared/intrinsic-prototype-writes.ts` already answers whether a file may
patch the prototype. Where it does, call the method through the prototype instead of the built-in one. Programs that patch
nothing must keep the code they have, to the byte. Done when both forms are right on all paths.

Semantic fixes to the old direct-AST path are frozen (`plan/method/ir-only-development-freeze.md`). First find out which of these
programs the ordinary path lowers through the IR or shared code, and fix them there. The rest needs a decision of the owner.
