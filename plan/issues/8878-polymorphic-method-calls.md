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
related: [7354, 7791, 8857, 8871, 9008]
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

Ported on 2026-12-24 onto #9008 (which holds what main lacked of #8857), unchanged but for the base. CPU time per run, node
22.24, shared box with a load of 12 to 16. The variants alternate inside one process, 5 to 7 processes, order reversed in
every other one. "Ratio" is the median over the processes of the ratio of medians. The base against a copy of itself gives
0.992 for deltablue and 1.002 for richards.

| Bench | #9008, min ms | This change, min ms | Ratio | Ratio, O4 | Bytes |
|---|--:|--:|--:|--:|--:|
| deltablue | 2.324 | 2.227 | 0.961 | 0.959 | 380,447 → 382,291 |
| richards | 1.333 | 1.280 | 0.992 | 0.952 | 308,633 → 309,007 |
| raytrace, splay | | | same bytes | same bytes | 438,630 and 275,066 |

deltablue against main `d85e64513b`, with #9008: 0.930.

- raytrace gains nothing: its classes assign an object literal to `prototype`, and those methods get no hint.
- Calls of the dispatcher per run, counted on #8871 (2026-12-23): richards 13,147 → 1, deltablue about 53,900 → about 3,500.
  Those left in deltablue are mostly functions on a constructor (`Strength.weaker = function ...`), which get no hint.
- Acorn (`tests/dogfood/acorn-prepared-standalone-corpus.mjs`): 23 of 23 trees, 2 of 2 API cases,
  2,410,338 → 2,410,586 bytes. Parsing its own source
  takes the same time within the noise (13 processes each, fastest call per
  process, median: 53.2 ms; two copies of the build without this change:
  56.7 and 52.6 ms).
- `scripts/prepared-byte-identity.mts --from 0 --to 200`: no difference. No program of that list assigns one method name
  twice, so it shows only that other programs keep their bytes.

Not covered: methods of an object literal assigned to `prototype`, class methods, and functions on a constructor. A predicate
with several candidates returns a boxed Boolean.

## Independent review (2026-12-24)

By an agent with fresh context, against `e8d994896c` and main `0339183a1d`. No wrong result was found.

| Finding | Smallest program | Answer |
|---|---|---|
| `sameCarrier` dropped candidates whose closure has another layout than the first one. No program reaches it (none of 4 written for it and 10 random ones), and a callee of another layout fails the type test anyway | `A.prototype.m = function (p, q) {}`, `B.prototype.m = function* () {}` | removed, with its parameter. Three modules keep their text |
| At five candidates little is left of the gain | five classes, `all[i % 5].m(i)` | kept: 0.95 to 0.98 of #9008, so the limit of five is where it ends |

Checked besides: the 42 programs by hand and 719 random ones that #9008 lists, with two to five implementations for each name,
calls with none to four arguments, strict and sloppy `this`, primitives as receivers, getters, own properties and `null` or a
number in place of the method, `RangeError`s thrown inside, and one function under several names. The order of receiver,
callee and arguments is node's, also where an argument replaces the method.

## On top of PR 8393 (2026-12-24)

CPU time per run (thread time), 2026-12-24, node 22.24, box at load 11 to 18. The base is PR 8393 (`1ac3cbc587`) with main
`6e2e6a5932`. The variants alternate inside one process, 5 processes; "Ratio" is the median of the ratios of medians. The base
against a copy of itself gives 0.996 to 1.026.

| Bench | #9008 alone, ratio | With this change, ratio | #9008 alone, O4 | With this change, O4 |
|---|--:|--:|--:|--:|
| deltablue | 1.000 | 0.904 | 0.961 | 0.923 |
| richards | 1.017 | 0.982 | 0.958 | 0.947 |

deltablue against #9008 directly: 0.930. For richards the difference is within the noise. Acorn: 1,814,864 → 1,815,112
bytes, self-parse 1.012 (9 processes, a copy of the base 1.020).

PR 8393 gives a guarded predicate a second private entry for its truth value. A call with several candidates still gets a
JavaScript value: only a site with one candidate takes part (`soleCall`).

## On main with the structs of #8948 (2026-12-25)

Main `7306562e4d` calls the methods of proven instances directly by itself, so this change is left with ordinary objects, those whose
uses the analysis cannot follow. Octane's deltablue and raytrace now have the same bytes with and without it, richards grows by 246 bytes.
Four ordinary objects of two classes in an array, wasm-opt O4, 60 alternating windows, ns per call, minimum / median: 20.4 / 21.2 →
18.4 / 19.1. The test keeps its objects ordinary with `Object.keys`.
