---
id: 10003
title: "Methods of sloppy code run as fast as those of strict code"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
language_feature: functions
goal: performance
related: [9895, 8829, 7489, 8078, 7756]
---

# #10003 — Methods of sloppy code run as fast as those of strict code

## Problem

A bundler writes a program as a script without `"use strict"`. Acorn in that form parses slower than the same file with
the directive, or with `export {}` at its end. Everything else is equal.

Measured 2026-12-27 in V8 (Node 25.9), one process per build in turns, median of the warm rounds, on main 29c49c2e4 with
the PRs of #9912 and #9991:

| Acorn, bundled, parsing itself | ms a round |
| --- | --- |
| sloppy, before | 35 |
| sloppy, with this change | 29 |
| strict | 27 |

## Causes

1. **The known kind of `this`.** `dynamicCurrentThis` recorded that sloppy `this` is an object. An access of a known
   object is emitted without the guards for the other kinds. The fused reads (`fused-property-read.ts`) and the receiver
   views match the guarded form, so they passed over the shorter one.
2. **No receiver view where the method reads the argument again.** A method that calls a value keeps the `this` its
   caller passed beside the one it binds. `receiverView` turned such a sloppy method down, because its entry has one
   parameter for both. Acorn's `readWord` is one, and the proof that a word is ASCII ended there.
3. **The own `caller` of a sloppy function (#7489).** With this fourth key, the slot of `call` in the function's table
   lies behind two occupied ones. The read of `Function.prototype.call` checked one slot and gave up, on every
   `value.call(...)`. It never got to remember that `call` is absent.

## Implementation Plan

- `src/ir/program/dynamic-this-binding.ts`: do not record the kind. Sloppy and strict code emit the same access.
- `src/backend/wasmgc/program/receiver-arguments.ts`: `receiverView` reports `readsBoth` instead of refusing.
  `originalFunction` then enters the view's entry only with a receiver that has a layout, which is the same object
  before and after the binding. Every other receiver runs the original body.
- `src/runtime/wasmgc/values/hashed-own-absence.ts`: the version for a single slot goes away, its one caller takes the
  bounded loop the other three use. `source-closure-call-proof.ts` matches the loop, and the shared
  `oneBlockDeeper` moves its branches instead of two special cases.
- `src/backend/wasmgc/program/fused-property-read.ts`: a profiled build also counts the reads of an original that keeps
  its body.
- `f.caller` stays as V8 has it.

### Acceptance criteria

- The sloppy and the strict build of one program have the same functions with receiver views.
- `this` of a sloppy method agrees with node for a missing receiver, primitives, an array, a function and an object of
  another prototype.
- No Octane program gets slower (`check:speed`), nor do the ones compiled as scripts.
- Quality: one probe for the absence of an own key, no flag for its form.

## Result

- `tests/issue-10003-sloppy-receivers.test.ts`: the sloppy build now has the same functions with views as the strict one,
  and its rows run the original body with every other kind of receiver.
- `check:speed` against 05c131c29: Acorn 23.9 to 23.3 ms, the other programs within 1 % or the same code.
- Octane as scripts, best of eight, three processes each: Richards and Splay are the same code, DeltaBlue 2.19 to
  2.18 ms, RayTrace 0.72 to 0.74 ms, Earley-Boyer 82.3 to 82.3 ms.
- Size, as optimized with function names: Earley-Boyer 1.3 % and Box2D 1.5 % larger, since the methods of cause 2 exist
  twice.

Not part of this: a sloppy function that reads a name of the global object which the realm does not model stops at
`unmodelled:%GlobalObject%`, before and after (for example `var end = 2; peek = o.p; peek()` with `return this.end`).

Review by an agent with fresh context, 2026-12-27: six programs, no difference from main. Its five points on the code and
the tests are fixed: a second `oneBlockDeeper`, rows that did not reach the kept body, an untrue row title, reads that a
profiled build no longer counted, an unclear comment.
