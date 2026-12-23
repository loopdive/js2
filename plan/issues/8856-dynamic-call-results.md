---
id: 8856
title: "Prepared path: a number variable that takes the result of a dispatched call aborts its function"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/callresults
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: functions
goal: ir-full-coverage
sprint: current
related: [7687, 8049, 8402, 8633, 8668, 8696]
---

# #8856 — `var c = 0; c = h()` aborts where the dispatcher answers `h()`

## Problem

```js
export function run() { function h() { return 3 } var c = 0; c = h(); return c; }
```

On main fb4884f5f5 `run` has no body on the Prepared path (`standalone`): `assignment to "c" (f64) got dynamic`, for `+=`
`compound assign RHS has no numeric carrier (got dynamic)`. The same for `c = g(a).length` with a `const g = x => x + ''`,
`c += new E().a`, `c = Object.keys(o).length`, `c = Array.isArray(a)`, and for `c = k` with a global `k` that a function
rewrites with a string. Popular packages with such a function: ini, lines-and-columns, esprima, moment, big.js.

## Cause

from-ast gives a local an f64 slot unless `source-dynamic-provenance.ts` says that a store holds the dynamic value
(question `in-function`). That question answered only what the local's own function shows. It did not count a call by name,
`new`, a method of a built-in global, a global in its dynamic home, or a local copy of `this`. from-ast lowers all of them as
the dynamic value.

The reason for the restriction is gone. Since #8633 one fixpoint settles the homes, the results and the locals together, so a
local can ask what a call or a global holds and gets the answer that the lowering uses.

## Implementation Plan

- **Module:** `src/ir/dynamic/source-dynamic-provenance.ts`, in the existing `dispatcherResult`. No new module, no rule in from-ast.
- **Reuse:** a call by name asks the contracts that lower it. A source function: its result contract (`mayCarry`, as
  `may-carry` does). A closure: `allDynamicClosure`, which gives it its signature. A conversion (`Number`, `parseInt`):
  `prepareConversionResolvers`, whose plans from-ast lowers. A global: its home.
- **Removed:** the exemption of built-in receivers, which stood for `Math` and which `answersNumber` (#8668) states exactly;
  the special case for a member of `this`, now that `this` itself is the dynamic value.
- **`sourceFunctionCallee`** resolves an import too: the call of an imported function is a direct call with a typed result.

### Acceptance

- The programs above answer what Node answers, the construct as first store, in closures, `try`/`finally`, loops, with
  shadowed names, and in the order of evaluation.
- A local that only takes typed results (source functions, `Math`, conversions, annotated closures) keeps its f64 slot.
- Quality: the storage of a local asks the contracts that the lowering asks; no list of calls beside them.

## Result

Measured 2026-12-23 against main fb4884f5f5.

- `scripts/prepared-byte-identity.mts`, 805 programs: one row changed, 41 (`function k() { var t = 0; t = x; return t; }` with a
  dynamic global `x`). Its `k` was the abort and now has a body.
- Ten numeric kernels and four of `website/public/benchmarks/competitive/programs` (fib, array-sum, string-hash, object-ops):
  identical bytes, so no local of a hot loop left its slot.
- npm packages, with the CommonJS loader of branch `claude/npm-cjs-loader` merged in for the measurement: of 114 packages 47 → 49
  pass every case, 111 → 116 of 286 cases, none is worse: punycode 0 → 3 of 3, lines-and-columns 0 → 1 of 1, ini 0 → 1 of 2. esprima, moment and big.js no longer abort for this reason and stop at other gaps.

### Not covered

- A sloppy top-level function that reads its own `this` and is also read as a value is called through its binding
  (`requiresBindingCall` in `program-source-direct-calls.ts`). Its typed result then still refuses by name.
- `const h = (x: number): number => x`, called where it is written, is typed by its signature and still refuses by name.
