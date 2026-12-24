---
id: 8878
title: "Prepared path: a call of a method name with two to five implementations enters the right one directly"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7354, 7791, 8857, 8871]
---

# #8878: direct calls of method names with several implementations

## Problem

`obj.m(args)` enters the function directly when the source assigns exactly one function to `X.prototype.m` (#7791). With a
second implementation the call goes through the dispatcher `__call_fn_method_N`, which tests the type of the function
against each signature of the program and then calls it by reference. One run of deltablue does that about 53,900 times
(48,173 of them without arguments), one run of richards 13,147 times (`task.run`, five implementations).

What a perfect version can bring, measured on `f6985e9c75` (#8871), 2026-12-23:

- The dispatcher's own share of the samples is 5.3 % in richards and 5.1 % in deltablue.
- A small program that calls one method on one object needs 42.8 ns for four calls when a second class has the name, and
  26.7 ns when none has.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/analysis/prototype-method-targets.ts` | the hint of a call names up to five candidates instead of one |
| `src/shared/contracts/method-candidates.ts` | new: how one hint holds several ids. The front end joins them, the backend splits them |
| `polymorphic-methods.ts` | new: `__polymorphic_method_*`, one function per set of candidates and argument count. It reads the private tag of the callee once, compares it with each candidate and calls the match. Any other callee takes the dispatcher |
| `guarded-prototype-methods.ts` | a call keeps the list of its candidates. `enterMethod` is the part of `methodWrapper` that both kinds of wrapper need |

Reused: the private tag, the allocation check, the arguments and the omitted values of the existing guard. The shape of
`__guarded_method_*`, which `receiver-arguments.ts` and `record-construction.ts` match, stays as it is. Both look for that
name, so they leave the new function alone.

Why a hit is right: the callee is looked up as before, and its tag names one function of the source. A replaced, shadowed,
deleted, bound or built-in callee has no matching tag. A call with more arguments than a candidate has parameters does not
test that candidate, because the dispatcher has to keep the extra arguments.

Acceptance: every row of `tests/issue-8878-polymorphic-method-calls.test.ts` agrees with node; programs without a repeated
method name keep their bytes; Acorn's self-parse is not slower. Code quality: one copy of the direct entry, no second tag.

## Result

CPU time per run, node 22.24, both variants alternating in one process, 60 rounds of 20 runs, on a shared, loaded box (load 10 to
11, 2026-12-23). Base: `f6985e9c75` (#8871).

| Bench | Base, min / median µs | This change, min / median µs | Median ratio, two runs | Bytes |
|---|--:|--:|--:|--:|
| richards | 1932 / 1955 | 1873 / 1887 | 0.965, 0.965 | 364,136 → 364,510 |
| deltablue | 4317 / 4398 | 4108 / 4218 | 0.957, 0.958 | 463,017 → 464,861 |
| splay | 11186 / 14684 | 10923 / 14625 | 0.997, 1.000 | 311,059, same size |

The times are from a build that tested the closure type once per candidate signature. The final build tests it once and is
374 and 1,844 bytes larger than the base. Measured again at load 14 it gave 0.967 for richards and 0.980 for deltablue.

- Calls of the dispatcher per run: richards 13,147 → 1, deltablue about 53,900 → about 3,500. Those left in deltablue are mostly
  functions on a constructor (`Strength.weaker = function ...`), which get no hint.
- The small program: 42.8 → 31.2 ns with two implementations, 42.8 → 32.8 ns with four.
- Acorn (`tests/dogfood/acorn-prepared-standalone-corpus.mjs`): 23 of 23 trees, 2 of 2 API cases, 3,346,584 → 3,346,832
  bytes. The self-parse takes the same time (minimum 49.5 and 49.2 ms; in the other order 48.7 and 48.5 ms).
- `scripts/prepared-byte-identity.mts`: no difference in 805 rows, 762 of which compile. No program of that list assigns one
  method name twice, so it shows only that other programs keep their bytes.
- raytrace does not compile on this base (`Object.extend`).

Not covered: methods of an object literal assigned to `prototype`, class methods, and functions on a constructor. A predicate
with several candidates returns a boxed Boolean.

Next, from the profile of deltablue after this change: `this.elms.length` and its like leave the site cache, since an array is no
record. The generic Get, the lookup of built-in properties and the hash behind them take about 17 % of the samples.

Merged on 2026-12-24 with #8871, #8857 and main `685d94bc61`, without a conflict. The numbers above are from before.
