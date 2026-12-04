---
id: 7777
title: "Prepared path: one shared OrdinaryToPrimitive per program instead of a copy at every conversion site"
status: in-progress
created: 2026-12-04
updated: 2026-12-04
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7694, 7380, 7608]
---

# One shared OrdinaryToPrimitive per program

## Problem (measured 2026-12-03/04)

The dynamic-value legalization expands OrdinaryToPrimitive (§7.1.1.1,
`src/ir/program/ordinary-to-primitive.ts`, called from `conversionBuilders` in
`dynamic-value-chains.ts`) **inline at every ToString / ToNumber / `+` site**.
Its size grows with what the program can hold. Each conversion method arm from
`conversionMethods` (`dynamic-builtin-methods.ts`) is repeated at every site:
Error.prototype.toString, the wrappers' `valueOf`/`toString`, and Object.prototype's own.

The test262 harness `propertyHelper.js` is included by 899 ES5 files. It now
compiles above the 30 s compile cap on the Prepared path.

Each row below is one local compile of `built-ins/Object/defineProperty/15.2.3.6-4-86.js`
+ `propertyHelper.js` (standalone, `prepared-program-required`, unoptimized), so times
carry about ±3 s of noise:

| build | compile | binary |
| --- | ---: | ---: |
| `31c2f92e5e` (before #7694 / PR #7741) | 32.7 s | 474,047 B |
| `88361d5541` (#7741 merged) | 47.7 s | 643,072 B |
| main `53b8df2169` | 40.0 s | 643,072 B |
| main `53b8df2169`, every OrdinaryToPrimitive replaced by its run-time abort (experiment, traps) | 16.2 s | 259,733 B |

- The #7694 step comes from reserving the Boolean and Number wrappers whenever an
  array method is read as a value. propertyHelper does that with
  `Function.prototype.call.bind(Array.prototype.join)`. The wrapper arm then joins
  every inline copy. For example, `isNegativeZero` grows from 926 to 1,594 WAT lines.
- The reservation is correct: a borrowed `join` can receive a primitive `this`.
  Narrowing it is therefore not a fix.
- The last row bounds what outlining can save at about 383 KB of 643 KB and about
  24 s. Outlining keeps one copy plus one call per site, so the real saving is lower.

## Implementation Plan

**Target structure.**

- New pass-level helper module `src/ir/program/shared-to-primitive.ts`, owned by the
  legalization. For each `(receiver kind, hint)` a program uses, it builds one
  synthesized IR function: `__ir_ordinary_to_primitive:<kind>:<hint>`.
  - Its body is today's `ordinaryToPrimitive` expansion, unchanged in content.
  - Its result is the primitive **as a carrier value**. A built-in `toString`'s text
    (`answer.text`) becomes a carrier string.
- Each conversion site in `conversionBuilders.toPrimitive` emits one `call` to that
  function, then finishes with its own `answer.primitive` on the carrier result.
  Each site keeps its own ToString / ToNumber / `+` finish. Only the shared part
  moves.
- Registration follows the existing synthesized-artifact path in
  `src/ir/integration.ts` (`BuiltFn.synthesized`). The precedent for a pass that
  appends a function is `fnctor-argument-projection.ts:433`. The synthesized
  function is legalized like any other function, once.

**Reuse and duplication.**

- `ordinaryToPrimitive`, `callIfCallable` and `conversionMethods` stay the single
  source of the arms. No arm is copied or dropped.
- The `ToPrimitiveAnswer.text` / `.primitive` split narrows: the shared body needs
  only a carrier answer. Each caller's finish becomes the existing `primitive` arm.

**Open points to settle before code.**

1. **Abort sites.** `abortText` (`dynamic-value-chains.ts`) keys a site by function
   and reason (`abortBodies.site(fn, reason)`), not by instruction. Inside the shared
   function the reason text stays the same and the owning function becomes the
   helper. 10 tests assert these reason texts, among them `issue-1525`, `issue-7579`
   and `issue-3912`: they assert the text, not the owner. The helper needs a site
   owner that `abortBodies` accepts.
2. **Sealing.** #7380's self-authentication (closure and descriptor inventories) must
   accept a legalization-synthesized unit. Check with the #7380 owner before code.
3. **Hint `default`.** `+` uses hint `number`. Confirm that a single `number` function
   serves both ToNumber and `+`.

**Acceptance.**

- Correctness:
  - `15.2.3.6-4-86.js` + `propertyHelper.js` compiles under 30 s locally.
  - Its binary is no larger than the pre-#7741 474 KB.
  - The test still runs.
- No regression:
  - No test verdict changes on the ES5 propertyHelper cohort or the existing
    ToPrimitive tests (`tests/*to-primitive*`, `issue-7561-wrappers`, `issue-7671*`).
  - JS-host (`gc`) output stays byte-identical.
- Code quality:
  - The conversion sites shrink to a call plus their finish.
  - `ordinary-to-primitive.ts` keeps one concern.
  - No second copy of any arm.
  - No growth in `dynamic-value-chains.ts`.

**Expected yield (estimate, not measured).** Up to the 899 ES5 files that include
`propertyHelper.js`, wherever their only blocker is the compile cap. Before claiming
a number, measure it on a CI IR-path run.
