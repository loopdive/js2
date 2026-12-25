---
id: 9106
title: "Prepared path: `<`, `<=`, `>` and `>=` of untyped values compare Numbers in place, every other pair in one shared function"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
goal: performance
related: [8474, 8835, 9048]
---

# #9106: shared functions for the relational operators

## Problem

`a < b` of two values of unknown type wrote all of IsLessThan (§7.2.13) at the site: a ToPrimitive per side with a test and
an arm per kind, a test for two strings, then ToNumber of both. Two Numbers passed about a dozen tests first, and the pass
that keeps numbers out of boxes (#9048) found no number test of the operands to work with. `+` (#8474), the numeric operators
(#8378) and `==` (#8835) already compute Numbers in place and leave the rest to one shared function; the relational
operators were left out.

## Implementation Plan

- `relational` in `src/ir/program/dynamic-comparisons.ts` asks `numbersOrShared` where both operands may be Numbers and one
  may be an object. Without an object nothing converts, and the algorithm stays at the site. The shared function of each operator is its general algorithm, unchanged.
- The rows of the shared functions come from `operatorRows` in `to-primitive-variants.ts`, which the numeric operators use.
- One function compares two Numbers for the relational operators, `==` and `===`; `relational` had its own copies. `x === 1`
  and `x == 1` now name their operands in source order; that is all that changes in programs without these operators.

Acceptance: every pair of kinds answers what node answers, with conversions in the same order; no Octane program gets slower.

## Result

Milliseconds per run, node 22 on a shared cloud machine, least of 12 runs, four rounds in turns against main 911872249e:

| Program | Before | After |
| --- | ---: | ---: |
| `if (x > m) m = x; if (x <= s) s++` over array elements (5 million passes) | 58, 58, 58, 72 | 42, 41, 42, 41 |
| the same shape, each operand from a helper `uint(x)` | 97, 97, 98, 96 | 102, 102, 104, 103 |
| navier-stokes | 95, 90, 92, 93 | 91, 86, 91, 91 |
| crypto | 76, 73, 99, 74 | 72, 74, 74, 75 |

raytrace, deltablue and richards stay the same. crypto's module shrinks by 2.1 %, navier-stokes' by 1.3 %, the other Octane
modules by 0.3 %; a program with a single such comparison grows by 59 to 92 bytes. The helper's case loses 5 % because V8 no longer
puts the array read into the caller.

## Review

An agent with fresh context found no wrong answer and no changed order of conversions on either backend. Fixed after it: two
sums, which are never objects, got a shared function too, which brought every conversion into the module (532 bytes). The 260
test262 files of the four operators and of `for` on the IR path: 254 pass, 6 stop at a run-time `eval`, which main refuses too.
