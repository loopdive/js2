---
id: 9099
title: "Values of sealed instances stay in their own types: int32, null and undefined, globals, arrays"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9045, 9065]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: hooks only; the logic is in `src/ir/classes/sealed-*.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
  - src/ir/dynamic/source-dynamic-contracts.ts
  - src/ir/dynamic/source-dynamic-provenance.ts
func-budget-allow:
  - src/ir/dynamic/source-dynamic-provenance.ts::provenanceWith
  - src/ir/dynamic/source-dynamic-contracts.ts::prepareProgramDynamicContracts
---

# Values of sealed instances in their own types

## Problem

After [9045](9045-direct-calls-on-sealed-instances.md) richards takes 300 µs per run (V8: 60 to 80). What its hot
functions still do, read in their Wasm (8b68f77943, 2026-12-24):

- A reference that can be null and undefined becomes a dynamic value at each read, with two tests and a call, although
  only the path that throws uses it.
- The generic read of a null receiver is one arm of a value `if`, so the result of `a.b.c` is dynamic again.
- Integer fields and constants are f64. `state & STATE_HELD` converts them bit by bit.
- `var STATE_SUSPENDED = 2` is a dynamic global: only the checker's order of reads proves a typed one.
- A `var` without an initializer is dynamic.
- `this.blocks[id]` goes through `__member_get`.

## Implementation Plan

- `IrFunctionBuilder.deferValue`: a value that is emitted at each use. `sealed-values.ts` gives the dynamic form of a
  reference this way.
- `sealed-instances.ts`: a receiver known as a reference is tested for null in a statement of its own, whose arm throws.
  What follows has one receiver and the type of its slot.
- `sealed-shapes.ts`: the storage `int32`. The site's value stays a number (f64), and `passes/narrow-integers.ts` takes
  the word where the user is an integer operation.
- `sealed-facts.ts` `holdsScalar`: the analysis knows whether a read runs before the first store of a top-level `var`.
  `module-binding-script-var-home.ts` takes it as a second proof.
- `sealed-locals.ts`: the slot of a `var` without an initializer. `object-flow/first-store.ts` shows where its undefined
  is never read.
- `constant-vars.ts`: a name whose only store is a number that every read finds is that number.
- **Quality criterion:** no new module above 400 lines, and outside `sealed-*.ts` no code knows a sealed type. A program
  without a sealed constructor keeps its bytes.

## Result (2026-12-24, 18:35 to 18:57)

CPU µs per run, minimum / median, alternating, `main` 2d6da74dda, `8948` 6282df60b4, `9045` 8b68f77943. Load 1.4 for
richards and deltablue, about 2.5 for the others, whose differences are below the noise.

| Program | main | 8948 | 9045 | 9099 |
| --- | --- | --- | --- | --- |
| richards | 1284 / 1362 | 753 / 781 | 292 / 309 | **146 / 150** |
| richards O4 | 1150 / 1405 | 693 / 808 | 347 / 406 | **138 / 173** |
| deltablue | 2259 / 3505 | 1798 / 2168 | 1537 / 1727 | 1523 / 1816 |
| deltablue O4 | 2349 / 2594 | 1808 / 2049 | 1465 / 1567 | 1485 / 1617 |
| splay | 9302 / 10981 | 8648 / 10191 | 8236 / 10093 | 8399 / 10176 |
| crypto | 78500 / 105824 | 78269 / 90649 | 79928 / 89322 | 83053 / 89682 |
| raytrace | 52707 / 72009 | 53208 / 70555 | 52152 / 71225 | 52906 / 71945 |

What each step gave richards (minimum, a run per step against the one before): receivers tested once 299 to 236, typed
globals 226 to 211, int32 storage 212 to 203, `var` without an initializer 202 to 181, constants 180 to 142.

- Bytes, plain / O4: richards 195424 / 151094, deltablue 230853 / 182021, splay 195673 / 150210, crypto 368304 / 303275,
  raytrace 254362 / 203810.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep the bytes they have on the parent branch.
- Acorn: 10 of 10 syntax trees equal node's. It is larger than on main (1365908 bytes, main 1265790, 8948 1399777) and
  takes 36 s of CPU to compile (main 33 s, 8948 41 s; one run each). Why, and what it gives: the review of
  [9045](9045-direct-calls-on-sealed-instances.md).

## What is left

- `this.blocks[id]` with a number the facts do not know as one goes through `__member_get` (10 % of richards).
- An element read can give undefined, so references that come from an array still have three states and two tests.
- A number that can be null or undefined (`currentId`, `a1`) stays dynamic.
- Constructors are still called through the generic path.
- deltablue gains nothing here: its cost is in `__get_with_property_read_base` (30 %) and generic calls.

## Independent review (2026-12-24)

The reviewer of 9045 went on with this branch: 75 more small programs for integers, constants, script `var`s and first
stores, and random programs against node and 8948.

| Finding | Smallest program | Outcome |
| --- | --- | --- |
| **Wrong result**: a constant that the module exports. The host can store in it. | `export var J = 5` with a reader `f`, then `J.value = 9`: `f()` gave 5 | fixed in 9045: an exported variable is open, so it is no constant and no int32 |
| Constants and typed globals inherit what 9045 says about the global object. | `globalThis.K = 6` | fixed there |
| **Compile time grows with the square of the names**: `isStoredBeforeRead` walked the whole function once for each `var` without an initializer. | one function of 800 such `var`s and functions: 17.7 s, 9045 1.1 s | fixed: the walk goes only where the name is, 1.5 s |

- **Not confirmed:** int32 overflow through `+=`, `++`, `*` and a parameter, -0 through `-x`, `* 0`, `%`, `Math.round`,
  division, `>>>`, a `var` read before its store by a function, a generator, a loop or a `switch`, stores by a closure,
  a pattern, `for (K in …)`, a second `var K`, the dead zone of `let` and `const`, a constant shadowed by a parameter or
  a hoisted `var`, null and undefined in one reference.
- **Rebutted:** `var K = ~4; … var t = K; t = t.r;` ends in the run-time abort. That is the general path's limit for a
  local number that is given the property of a number: main does so for `var K = 3`, without any constructor. Typed
  globals only make it reach more names.
- **Not covered by any answer:** programs that change a constant with `eval` or `Function` end in the run-time abort, as
  on 8948.
- **Rebutted:** `constant-vars.ts` evaluates an initializer itself. `numericLiteralValue` and `constBindingNumber` know
  only literals and `const`, and trust the checker's declaration, not that every read comes after the store.
- **Verdict:** ready.
