---
id: 8620
title: "A spread argument counted at run time in a call of a module's function on the Prepared path"
status: in-review
assignee: ttraenkler/codex-test262
created: 2026-12-22
updated: 2026-12-28
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Backlog
task_type: implementation
area: ir
language_feature: spread
goal: ir-full-coverage
related: [8093, 8162, 8532, 8855, 8879]
---

# #8620 -- A spread argument counted at run time in module graphs

## Original report

A call whose arguments are counted at run time goes through the function's value (#8532). In a module graph that value is
missing in two cases:

| Call | Result |
| --- | --- |
| `import * as ns from "./m.js"; ns.f(...xs)` | the calling function aborts |
| `f(...xs)`, where `f`'s module imports another one, or runs no top-level code | the calling function aborts |

An imported `f(...xs)` works where the exporting module is a leaf with top-level code, and so does every literal spread.

## Reproduction

On 2026-12-28 at `ea111ca3a831`, the Prepared standalone probe passed 4 of 7 cases. A named import from a module
with only a function and one from a module with imports both returned 12 (#8855). A namespace call with a literal
spread returned 12. A declaration using `this` observed its namespace (#8879). All three ordinary namespace calls
with `...xs` aborted in the caller, including a re-export and modules with and without top-level statements.

Zod 4.6.7 forwards `checks.minLength(...args)` in `v4/classic/schemas.js` through an alias exported by
`v4/classic/checks.js` from `v4/core/api.js`. All 3 pinned dynamic samples hit the same direct-call refusal.

## Implementation Plan

- Share the call and value census in `src/ir/functions/function-declaration-values.ts` between names and resolved
  namespace members. Request only the callable's existing dynamic home when the source cannot count its arguments.
- In the direct namespace arm of `src/ir/from-ast.ts`, reuse the existing namespace binding read and the dispatcher
  for that case. The direct plan already excludes callees that need a receiver or read a rewritten binding. Keep
  literal calls on the direct path and retain the calling unit's refusal for typed parameters without a dynamic home.
- Check anonymous default functions too. On the same base, `ns.default(...xs)` has no direct plan, even with a
  literal array, and `import f` followed by `f(...xs)` aborts. Match the module's `default` symbol to the exact
  declaration in `program-callable-bindings.ts` and allow `program-source-direct-calls.ts` to use that function's home.
- Check the Prepared and public APIs on WasmGC and linear, including re-exports, argument evaluation, receiver
  binding and a typed negative control. Repeat the pinned Zod samples and distinguish any later failure.
- Quality criterion — one count predicate and one dynamic-call implementation, no new module initialization path,
  no whole-namespace materialization for a single receiver-independent function and no budget increase.

## Result

The declaration census now records calls through names and namespace members together. A direct namespace plan
identifies an immutable function that cannot observe its receiver. When the source cannot count the arguments,
the existing dispatcher reads that function's home before collecting them. Both statement and expression calls
use this path. An anonymous default export gets its exact callable symbol from the module.

The public and Prepared entries on WasmGC and linear returned the expected values for all 12 combinations of
the three original failing graphs and all 12 combinations of the anonymous default cases (direct import, namespace
or re-export). The four prior successes kept identical binaries in all 16 comparisons. Internal TypeScript
`number` annotations are erased. Calls spreading into retained `i32` parameters still refuse the calling unit
for both a named and a namespace import. An unrelated `i32` export remains callable with a literal spread.

The pinned Zod 4.6.7 operation `z.string().min(2).safeParse` now matches Node for 3 of 3 samples, up from 0 of 3.
Both raw and optimized standalone Wasm return 0 for `"x"` and 1 for `"ok"` and `"good"`.

The separate reachability problem where an export read only through `this.x` can be removed before IR planning
also occurs on the base. This change keeps the namespace receiver for those calls and leaves pruning unchanged.
