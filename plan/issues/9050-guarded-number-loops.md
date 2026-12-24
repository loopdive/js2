---
id: 9050
title: "Prepared path: a loop on Numbers behind one test of the values that come in"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [3760, 7683, 9025, 9044]
---

# #9050: number loops that start with a value of unknown kind

## Problem

```js
let x = o.x, y = o.y; const k = o.k;
for (let i = 0; i < 1000; i++) { const q = x * k - y; y = x + 0.1; x = q > 2 ? q - 3 : q; }
```

Every value the loop stores is a Number, but what comes in is a property of an object, so no proof types `x` and `y`.
They stay dynamic: each read tests the kind, each store makes a box, and `x + 0.1` may be a concatenation.

Measured on main `ebafc811a5`, 2026-12-24, node 22.24.0, ms per call of the loops above in `run(200)`:

| Loop | V8 | main | loop variables forced to f64 by hand |
|---|---|---|---|
| variables from an object | 0.32 | 2.31 | 0.34 |
| sum over an array of unknown elements | 0.11 | 3.81 | 3.07 |
| maximum over the same array | 0.11 | 4.87 | 3.15 |

So a guess about what comes in pays off; a guess about each value read inside the loop gains little until the reads
themselves get cheaper.

## Implementation Plan

ADR-0023, decision B: one test at the loop's entry, one special copy and the general one.

| Module | Change |
|---|---|
| `src/ir/analysis/number-loops.ts` | new. Assumes that the variables the loop calculates with are Numbers and gives up each one the loop then stores another value in. What is left depends on the loop's entry alone |
| `src/ir/program/guarded-number-loops.ts` | new. Builds the test and the copy: the variables in f64 slots, `ToNumber` gone, `+`, comparisons and equality on f64 |
| `src/ir/analysis/value-types.ts` | `numberInBox` and `forEachInstr` move here, each from a module of `src/ir/program/`, for both users |
| `src/ir/dynamic/source-dynamic-contracts.ts` | one call in front of the legalization, where the operations are still one instruction each |

- **Reused:** `slotSsaOf` answers what comes in, `mapNestedBuffers` and `mapDirectUses` copy.
- **Why the test may stand in front:** it reads slots and tags and nothing else, before the condition of the loop runs for the
  first time. A value of another kind takes the loop as it was.
- **Which variables take part:** those whose value reaches a `ToNumber`, or an operation whose other operand is a
  Number. `s = s + text` never does.
- **A variable that each pass stores before it reads** (`let q` in the body) needs no test and is not stored back. One
  that is known to come in as a string, `null` or `undefined` stays dynamic.
- **When a copy is worth it:** more tests and boxes go away than boxes are added for calls and stores that want one. The
  outer loop is copied, unless an inner one has more such variables. At most 400 instructions per function are
  copied. With `prefer: "compact"` (issue 9027) this limit belongs in `buildLimits`, once that is on main.
- **Not copied:** loops in a `try` (the handler would read the old variables), with a jump to a label outside, in
  generators and async functions.

**Quality criterion:** the analysis builds nothing. The builder only picks among the loops the analysis offers, within
the size limit; it never judges a value.

**Acceptance criteria:** each row of `tests/issue-9050-guarded-number-loops.test.ts` agrees with node; the first loop of the
table is level with V8; Octane and Acorn do not grow or slow down.

## Result

ms per call, minimum of interleaved rounds, V8 from node 22.24.0, base main `ebafc811a5`, 2026-12-24:

| Loop | V8 | main | now |
|---|---|---|---|
| variables from an object | 0.33 | 2.45 | 0.34 |
| the same loop, its variables are parameters | 0.8 to 1.5 | 2.65 | 0.34 |
| comparisons, truth, equality and `s \| 0` on such variables | 0.27 | 4.76 | 1.27 |
| sum or maximum over unknown elements | 0.11 | 3.85, 4.88 | unchanged |

- The module of the first loop grows by 158 bytes, those of Octane (richards, deltablue, raytrace, splay) by 773, -779, 329 and 770 bytes
  of about 300 kB, and Acorn by 944 bytes of 2.4 MB. The Octane times stay within 3 %.
- 860 random programs of loops (nested, labelled, with strings, objects, `valueOf` that throws, BigInts) agree with node,
  except for those that main gets wrong as well: a string of 16 or more digits becomes a number that is off in the last place.
- The review found one wrong result, now a row of the test: a loop inside a loop took a variable for a Number that the
  general copy had turned into a string on an earlier round.

## Follow-ups

- A value read inside a pass (`s += a[i]`): restart that pass in the general copy when it is no Number (ADR-0023). It needs a
  read of an element that runs no getter.
- `%` and `**` of two dynamic values, and `++` and `-x` in a program that holds BigInts, still give the variable up.
- The tests of issue 9022 that make a check fail on purpose should ask here too, once they are on main.
