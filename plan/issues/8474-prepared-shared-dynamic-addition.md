---
id: 8474
title: "Prepared IR path: a dynamic `+` adds Numbers in place and shares the rest of its algorithm"
status: in-review
assignee: ttraenkler/claude-lead
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7526, 7682, 7777, 8030, 8378, 8487]
---

# #8474 — the dynamic `+`

## Problem (measured)

Every `+` over operands the compiler cannot type holds the whole algorithm of §13.15.3: both operands' ToPrimitive, the
string test, the concatenation with both ToStrings, and last the sum of two Numbers. A Number passes every other
kind's test first.

```js
function add(a, b) { return a + b; } // 392 bytes; `a - b` is 114
```

2026-12-22, main f1df84e337, target standalone, no BigInt in the program. CPU time of one loop iteration, best of 6:
`r - b` 1.2 ns, `a + b` 6.2 ns. 200 functions `a + b`: 140,055 bytes and 2.4 s of compile time; 200 functions `a - b`:
83,638 bytes and 1.3 s.

## Implementation Plan

1. `src/ir/program/shared-operator-site.ts` (new, one function): a dynamic operator's site. `numbersOrShared` tests each
   operand that is not known to be a Number, does the operation of two Numbers in place and calls the operator's shared
   function otherwise. #8378 writes the same shape for `-`, `*`, `&`, ... in a program that holds a BigInt and takes this
   function when it merges main, in place of its own.
2. `src/ir/program/to-primitive-variants.ts`: the shared functions of #7777 get a parameter list, so one can take two
   operands, and a table of shared operators with `+` as its first row.
3. `src/ir/program/dynamic-addition.ts`: `additionBuilder` moves out of `dynamic-value-chains.ts`, which was 775 lines. It
   answers `site`, taken where both operands may be Numbers and one may be more, and `whole`, today's algorithm
   unchanged: the shared function's body and every other site's code. A `+` answers a Number or a string, which the next
   `+` of a chain now knows.

What stays at the site: the refusal of a program that names a `Symbol` it does not hold (in the converting function),
and the program-wide abort site of a BigInt sum (at the first addition). A program without shared conversions
(`sharedToPrimitive`) writes the algorithm in place as before.

### Acceptance criteria

- Numbers faster; no string row slower than main.
- `"a" + v` and other sites with a decided kind keep their code.
- Refused and aborting programs keep their verdicts and names.
- Census lists: no pass lost. Bytes: before and after over the byte fixture.
- Code quality: one site shape for all dynamic operators, no second copy of the algorithm.

## Results (2026-12-22, main f1df84e337 against this branch, target standalone)

CPU time of one loop iteration, no BigInt in the program, best of 6, two runs:

| loop | main | now |
|---|---|---|
| `a + b`, integers | 6.2-6.5 ns | 2.9-3.0 ns |
| `a + b`, fractions | 9.3-9.5 ns | 4.4 ns |
| accumulator `r = r + b` | 7.1-7.5 ns | 6.8-7.1 ns |
| `"ab" + 4` | 20.2-20.3 ns | 19.5-19.8 ns |
| `"ab" + "cd"` | 20.3-20.4 ns | 19.8 ns |
| building one long string | 10.9 ns | 10.3-10.4 ns |
| Numbers and strings mixed | 36.7-36.8 ns | 34.7-35.3 ns |

Size:

| program | main | now |
|---|---|---|
| 200 functions `a + b` | 140,055 B | 74,070 B |
| one function `a + b` | 59,079 B | 59,162 B |
| Acorn's standalone corpus module | 2,979,535 B | 2,938,233 B |

The 200 functions compile in 1.2 s instead of 2.4 s. Acorn: the 23 syntax trees and both API checks match on both sides;
the paired parse is 37.0 and 37.7 ms on main, 36.1 and 37.4 ms now (ratio 0.973 and 1.001: no difference shown).
Acorn's compile time is not given: one run each on a busy machine is no measurement.

Byte fixture, 805 programs: 802 identical, no verdict changed. All three that changed: +137 of 23,184, +81 of 58,775,
-47 of 23,544; together +171 of 5,033,237. A program with a single mixed `+` pays for the function; the second site is
already cheaper.

Census on the Prepared path: the 336 BigInt files and the 640-file control list (402 pass, 238 skipped) have the same
verdict and the same message on both sides, file by file. Nothing gained, nothing lost.

Evaluation order, checked against the engine running the test: ToPrimitive of the left operand before the right one, with
`valueOf`, `toString` and `@@toPrimitive` that log or throw; a Symbol operand; `+=` on a property whose getter has an
effect. Refusals and aborts keep their names: a program that names a `Symbol` it does not hold, and a sum with a BigInt.

## Not done

- An accumulator `r = r + b` keeps its time (7.1 to 6.8 ns): each round waits for the packing of the round before into a
  dynamic value. That is #8487.
