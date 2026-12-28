---
id: 10369
title: "Avoid repeating source analysis for rewrites independent of the global eval binding"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
language_feature: eval
goal: npm-library-support
related: [9971, 10218]
files:
  - src/test262/prepared-inlined-evals.ts
  - tests/issue-10369-reuse-eval-rewrite.test.ts
---

## Problem

The standalone compiler can analyze an entire package twice when writing
`Function(body)` as a call to the run-time text library. A potential write
to the global `eval` binding triggers the retry even where that binding
plays no part in any edit. jsdom 30.0.1 uses this form in its event helper.

## Implementation Plan

- Measure calls to the analysis callback of `withWrittenForms` on
  `f1b0a7d3` with the run-time text library enabled. Include the original
  jsdom helper in a small graph and a control that needs a guard.
- In `withInlinedEvals` in `src/test262/prepared-inlined-evals.ts`, track
  whether the first pass consulted `InlineEvalFacts.mayReplaceEval`.
  Only skip the mutation scan and retry when all edits are independent of
  that fact. Keep the existing rewriter, compile gates and source marks.
- Keep one fact object per pass and reuse the existing edit traversal.
  Avoid package-specific tests in the compiler and any extra syntax scan.
- Cover independent and dependent rewrites in
  `tests/issue-10369-reuse-eval-rewrite.test.ts`. Check the analysis
  counts, source mappings, guarded and optional calls, and nested evals.
  Compare phase times and rewritten outputs on the same inputs.

## Implementation Summary

`withInlinedEvals` now passes one shared facts object to every file in
each pass. The first pass records any read of `mayReplaceEval`, including
reads that rule out an edit. On a read, the original mutation check still
runs on the resulting graph and can request the guarded rewrite from the
original sources. Without a read, both the scan and the retry are redundant.

## Measurements

On 2026-12-28 the comparison against `f1b0a7d3` used Node 25.9.0,
standalone IR, the real checker and `RUN_TEXTS`. Each sample started
with a fresh analysis. Timing covered only `withWrittenForms`, including
its analysis callbacks.

- The inputs were jsdom 30.0.1's original `create-event-accessor.js`,
  `nwsapi.js` from `@asamuzakjp/dom-selector` 8.3.2 and an entry module
  exporting a setter for `globalThis[key]`. After four warm-up pairs,
  20 pairs in alternating order took medians of 53.35 ms before and
  29.19 ms after. The candidate was faster in 19 pairs. Callbacks fell
  from two to one with two edits per helper. This measures three files,
  excluding the rest of the package and subsequent compilation.
- The jsdom helper with an empty entry module also went from two
  callbacks to one. The guarded control with `eval("42")` and
  `Function(body)` still needed two. Across 400 alternating pairs
  its median was 0.841 ms on both versions.
- All 13 graph comparisons matched in rewritten files, edit history,
  original statement text and diagnostics. All five standalone Wasm
  comparisons were byte-identical. The guarded module returned 42
  before replacing `eval` and 0 afterwards. A QuickJS module containing
  a read of `globalThis.eval` ran dynamic bodies returning 42, 35 and 41.
  Without that explicit read both builds trap on a computed write to
  the unreferenced global after returning 42 and 35.

## Scoped tests

The [new suite](../../tests/issue-10369-reuse-eval-rewrite.test.ts)
passed 5/5, up from 4/5 on the base. Source keys, class forms, guarded
eval, replaced eval and the selected run-time text module test passed
26/26. The [optional call suite](../../tests/issue-9276-optional-indirect-eval.test.ts)
passed 6/8 on both revisions. Both expected refusals already compile on
the base. The missing-callee case returns and the class-field case traps
on both revisions. No full jsdom build or Test262 run.

An additional control on both revisions wrote `undefined` through
`globalThis[k]` with `k = "eval"`. The optional call `eval?.(n += 1)`
incremented `n` and returned 1 instead of skipping the argument and
returning `undefined`. Both modules matched byte for byte. With an
explicit `globalThis.eval` write, both passed. The optional-call
classification and the dynamic text rewrite need separate corrections.
