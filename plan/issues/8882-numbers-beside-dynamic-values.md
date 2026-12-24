---
id: 8882
title: "Prepared path: a Number computed in an untyped variable stays beside its dynamic value"
status: backlog
sprint: current
created: 2026-12-23
updated: 2026-12-24
assignee: ttraenkler/claude-octane
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
depends_on: [8881]
related: [8757, 8881, 8891, 8946, 8954]
---

# #8882 — A Number beside its dynamic value

A variable of no known type holds the dynamic value, so `s = s + i * step` boxes each result and the next operator tests and
unboxes it. In `am3` of Octane's crypto that is four variables per step of the loop.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/analysis/number-homes.ts` (new) | pure: which slots and results of an `if` gain by holding three parts, namely whether they hold a Number, that Number, and any other value. They gain where a loop stores a boxed Number, an operator asks for one, and the box is needed elsewhere no more often |
| `src/ir/passes/split-boxed-numbers.ts` (new) | splits those homes, answers a test from the parts, and makes a box only where the dynamic value itself is needed |
| `program-middleend-ir.ts` | runs it after `forwardBoxedNumbers`, before the hygiene round, which removes the boxes nobody reads and the arms nobody takes, so `narrowIntegers` (#8891) sees the f64 |

A function with several blocks, one that suspends, and slots that another instruction keeps its own state in stay as they are.

**Acceptance:** node's answers where a variable changes its kind in loops, branches, handlers and closures; no box in a loop
that only computes; no program slower to compile by more than the noise; Acorn not slower; no second mechanism for what the
hygiene round already does.

## Result

Measured 2026-12-24 against main d85e64513b, each program alone and alternating, with a load of 7 to 14 from other work. CPU
time, minimum / median. This branch includes #8881.

| Program | main | with #8881 | with both |
|---|---|---|---|
| crypto, ms | 209 / 301 | 189 / 301 | 196 / 276 |
| crypto again, ms | 201 / 293 | 190 / 302 | 177 / 280 |
| navier-stokes, ms | 105 / 153 | 112 / 159 | 109 / 158 |
| richards, ms | 1.50 / 2.11 | 1.35 / 2.09 | 1.32 / 2.12 |
| deltablue, ms | 2.44 / 3.81 | 2.41 / 3.76 | 2.33 / 3.85 |
| Acorn parses itself, ms (3 rounds) | 48.9 / 84.9, 50.4 / 81.5, 52.4 / 89.7 | 48.6 / 81.8, 55.5 / 85.6, 55.5 / 89.2 | 54.5 / 85.7, 54.3 / 85.1, 52.6 / 87.3 |
| the loop of `am3` alone, us | 110 / 140 | 118 / 139 | 66 / 103 |

On top of the open element reads (#8954), where crypto spends less time elsewhere, it is 187 / 284 to 168 / 254 ms. The 86.4 to
65.7 ms this file named before did not repeat. Compile time of crypto and Acorn is within the noise.

## Independent review (2026-12-24)

| Finding | Answer |
|---|---|
| A straight function of 800 statements on untyped values grew from 560,682 to 828,697 bytes and from 35 to 51 s of compile time | fixed: only a home that a loop computes is split. The function now has the size it has without the pass |
| The pass folded conditions, dropped arms and moved boxes into the arms that need them, beside `constantFold`, `deadCode` and `gvnCore`, which run right after it | fixed: removed. Leaving each out changed neither crypto nor the `am3` loop measurably. The two modules went from 576 to 451 lines |
| Names were followed to their end by recursion, one level per link | fixed: one pass in the order the names are given |
| Three parts could go stale beside a changed value: closures, `continue`, fallthrough, handlers, `finally`, generators, `arguments`, BigInts, beyond 2^53, -0 | no case found. A captured variable is no slot; a function that suspends is left out; what a loop or handler writes is forgotten before it. Two tests and random programs, see below |
| It repeats `forwardBoxedNumbers` | partly: both read a Number from its box. That pass follows one value, this one a variable that is written on several ways, which the other says it must not follow |
| A loop of 800 small loops grows by a quarter (245,657 to 304,918 bytes) | stays: that is the price of three parts in every loop |

Random programs of 24 functions: 3 with 529 calls of each, and 3 with 676 and a closure that writes the variables, gave node's
answers throughout. With a write to `arguments[n]` some answers differ from node's, equally often with and without this
change in all 6 programs, and in the one that was also run on main (for example `function f(a, b, c) { ++c; arguments[0] = 7; return c; }` stops at run time on main).

Verdict: correct, but about 450 lines buy 5 to 12 % on crypto and nothing on the other four. Not worth merging for now, hence
`backlog`. Take it up again where a program that matters spends its time in loops on untyped variables, as the `am3` loop does.
