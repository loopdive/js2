---
id: 8996
title: "The ES2015 Math members (`log2`, `cbrt`, `sinh`, …) agree with node bit for bit and run on the Prepared path"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: stdlib
language_feature: math
goal: npm-library-support
sprint: current
horizon: m
es_edition: ES2015
related: [7566, 8402, 8906]
assignee: "ttraenkler/npm-corpus"
origin: "slices 5 and 6 of #7566; a probe of 245 built-in methods for the npm corpus (#8906)"
---

# #8996 — The ES2015 Math members

## Problem

`cbrt`, `expm1`, `log1p`, `log2`, `log10`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh` and `atanh` were still short
series (`src/stdlib/math.ts`), wrong by up to 1e8 ulp (#7566, Finding 2). The Prepared path never answers a wrong
value, so it refused a direct call and stopped the program at a call through a value: `Math.log2(8)` in a library
ended it.

## Implementation Plan

- **Bodies.** `src/stdlib/math/exp-log-es2015.ts` and `hyperbolic.ts`, ported from V8's `src/base/ieee754.cc` as
  `exp-log.ts` is. New leaf `__f64_outward_23` for cbrt's rounding on the bits; `__half_exp` holds the large-argument
  form that `sinh` and `cosh` share.
- **What this makes dead goes.**
  - `src/stdlib/math.ts`, and the `exact`/`legacy` marks with the lists derived from them: every library member is
    exact.
  - The Math providers' hand-kept dependency lists: the library's `callees` are the one source. Kept beside it, the
    provider of a callee was selected a second time and `expm1` could not be planned.
  - `AbortBodies.adopt` and `IntrinsicGap` (#8402): a second preparation of the program, only for an intrinsic without
    a body, which only these members were.
- **Reuse.** One `mathLibraryProvider` for the 23 providers that differed by the member's name.
- **Quality criterion:** no member has a mark, a list or a table row of its own beyond its body, its provider and its
  arity.

## Result

- 3,017,813 inputs per member (thresholds and their neighbours, every power of two, random bit patterns, ordinary
  ranges): no difference from node 22.24 and node 25.9, for all eleven. `tests/math-library.test.ts` runs its smaller
  set on compiled modules, each member with a wrong twin that must be reported.
- Speed, 2 million calls each, best of five, old against new body: between 0.5 (`cbrt`) and 1.6 (`tanh`) times the
  old time, all under 50 ns. The old bodies computed fewer terms than the result needs.
- `Math.hypot` and `Math.f16round` are the only Math functions without a form on this path (#7566, slice 7).
