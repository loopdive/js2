---
id: 8881
title: "Prepared path: ToNumber of an untyped value tests for a Number alone at the site"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
assignee: ttraenkler/claude-octane
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [7777, 8474, 8835, 8882]
---

# #8881 — ToNumber tests for a Number alone

`x & 255` on an untyped `x` tested five kinds in one condition (string, Number, Boolean, undefined, null) to take the
primitive unboxer, which then tested for a Number again, and called the shared conversion for objects and functions. Every
arithmetic and bitwise operand on untyped values paid for that.

## Implementation Plan

`toNumber` in `dynamic-value-chains.ts`: the site tests for a Number alone and unboxes it. The shared function
(`__to_number_slow`) converts every other kind, the primitives included. Where the program cannot share the conversion (it
holds Symbols), the other kinds are converted at the site, after the test for a Number. (#9380 ended that
exception.)

**Acceptance:** node's answers for every pair of kinds, the left operand converted first; one test and one call at a site.

## Result

Measured 2026-12-24 against main d85e64513b, four cores with a load of 7 to 14 from other work, CPU time.

| Program | Bytes, main | Bytes, this change |
|---|---|---|
| crypto | 422,809 | 409,866 |
| navier-stokes | 296,018 | 289,650 |
| richards | 331,915 | 330,682 |
| deltablue | 417,849 | 415,412 |
| Acorn | 2,410,338 | 2,411,116 |

Time: no measurable change. Crypto 209 to 189 ms at the minimum and 300.8 to 301.3 at the median, navier-stokes 105 to 112 and
153 to 159, richards 1.50 to 1.35 and 2.11 to 2.09, deltablue 2.44 to 2.41 and 3.81 to 3.76, Acorn 48.9 to 48.6 and 84.9 to 81.8.
The spread of one binary is larger than each of these differences.

Every program that converts an untyped value to a Number changes.

## Independent review (2026-12-24)

| Finding | Answer |
|---|---|
| A site called the shared function only where its value could be of every other kind. One proven to be no `null`, for example, got the whole conversion of objects in place, although the function converts it too | fixed: the site calls it wherever the value may be an object, and the comparison of the lists is gone. The four Octane programs came out the same size |
| main dropped the refusal of a program with its own `Symbol` (#8880) while the branch still asked for it | resolved as main has it |
| The left operand may convert after the right one, or twice | not so: 22 kinds in every pair with a trace of the conversions, and again with Symbols |
| It is a gain in time | not shown, see above. The reason to take it is one test at a site instead of five, and the bytes |

Verdict: correct and no larger than before; take it for its size and as the base of #8882, not for speed.
