---
id: 8835
title: "Prepared path: `==` of untyped values compares Numbers in place, every other pair in one shared function"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
related: [7354, 7777, 8474, 8829, 8841]
---

# #8835: one shared function for `==`

## Problem

`this.state == STATE_SUSPENDED` in Octane's richards compares two Numbers. The legalization of `dyn.eq` wrote all of
IsLooselyEqual (§7.2.14) at the site: four tests for a nullish side, fourteen for two objects, a ToPrimitive per side with
an arm per kind, then the string and the number comparison. The Numbers came last, after some 25 type tests.

The dynamic `+` had the same shape until #8474, which left Numbers at the site and the rest in one shared function.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/program/shared-operator-site.ts` | `numbersOrShared` takes the operands, the result and its type, so an operator that is no call can use it. Where an operand cannot be a Number the site is the call alone |
| `src/ir/program/dynamic-comparisons.ts` | the site of `==` (`looseEquality`), the shared body (`sharedLooseEquality`: two ordinary objects by identity first, then the former algorithm, unchanged), and `numbersEqual`, which replaces the two copies of "unbox what is not raw, compare" in `strictEquality` |
| `src/ir/program/to-primitive-variants.ts` | one row: `__loose_equals` |
| `src/ir/program/dynamic-value-legalization.ts` | the helper's arm; an `undefined` literal is known to be `undefined`, so `undefined == v` stays the short test `v == null` is |

A site stays as it was where nothing can be converted (a side is `undefined` or `null`, neither can be an object, or both can
only be objects), and in a program that shares no conversions (`sharesConverting`).

Acceptance: every pair of kinds answers as node; conversions run in the same order and number; one `__loose_equals` in a
program.

## Result

CPU time per run, node 22.24, 13 interleaved rounds in separate processes, median (minimum) in ms, 2026-12-23. Both sides
hold #8829 and #8841.

| Bench | Before | After | Median | Bytes |
|---|--:|--:|--:|--:|
| richards | 3.59 (3.55) | 3.09 (3.06) | -14 % | 241,304 → 239,072 |
| deltablue | 10.26 (10.02) | 9.07 (9.01) | -12 % | 293,094 → 284,762 |
| crypto | 302 (289) | 284 (274) | -6 % | 633,298 → 624,909 |
| splay | 12.61 (10.97) | 12.37 (11.06) | none | 214,623 → 213,302 |

`tests/issue-8835-shared-loose-equality.test.ts` pins the answers, which pass on the base too; the row that reads the sharing
fails there. 42 neighbouring test files fail in the same 50 rows with and without the change.

On main `63868a62c8` with #8829 (13 rounds, crypto 7, a less quiet machine): richards 3.95 (3.52) → 3.76 (3.10),
deltablue 9.10 (7.79) → 7.68 (6.64), crypto 304 (298) → 286 (274), splay no change; bytes 235,995 → 233,763,
288,585 → 280,253, 621,890 → 613,501 and 210,447 → 209,118.

## Review (2026-12-23)

| Finding | Outcome |
|---|---|
| B1 `this == this` calls `__loose_equals`, which brings every conversion along | Fixed: both sides objects only stays the identity in place. `o.m()` with `return this == this` compiles to the base's bytes (56,446). Rows: `this`, literals, a proxy; no `__loose_equals` and no `__to_primitive*` in the module |
| B2 the abort says "call of a Proxy" | Fixed: the shared body names the comparison, "dyn.eq of a Proxy". The function that aborts is `__loose_equals`, no longer the caller |
| B3 `result` and `resultType` of `numbersOrShared` equal the instruction's | Rebutted: under `!=` the result is a fresh value (`withSense`), and under `+` the instruction's type is still `dynamic`, not the carrier. Without the two parameters `add({}, [])` compiles to an abort ("value of composite type"). The comment says so |
| B4 stale header of `shared-functions.ts` | Fixed |

After the review, on main 4457040f2b: `scripts/prepared-byte-identity.mts` keeps 804 of 805 programs, and the other one
compares with `==`. Before, 212 programs without a `==` changed, because `x === 1` compared its operands in the other order;
`numbersEqual` puts the raw number first again. 40 neighbouring test files fail in the same 118 rows with and without the
change. The CPU times above were not taken again.
