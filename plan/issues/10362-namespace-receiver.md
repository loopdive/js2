---
id: 10362
title: "Keep exports read through a namespace call receiver"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: modules
goal: correctness
parent: 10339
related: [8620, 8879, 9577]
assignee: "ttraenkler/codex"
---

# Keep exports read through a namespace call receiver

## Problem

On main `f3c508b4d7ff10`, `compileMulti` produces `NaN` on both standalone and
linear for each of `ns.f(2)` and `ns.f(...[2])` in this program.

```js
// lib.js
export let x = 7;
export function f(n) { return this.x + n; }

// entry.js
import * as ns from "./lib.js";
export function run() { return ns.f(2); }
```

Calling a namespace member supplies the namespace as its receiver. The
declaration pass keeps `f` but blanks out `x` before the call is prepared.
Adding a separate read of `ns.x` makes both targets return the expected 9.
The same loss occurs without spread, independently of the work in #8620.

## Implementation Plan

- In `src/unreached-declarations.ts`, distinguish a namespace method call
  from reading the function as a value. Follow the receiver's property reads
  through the existing export reachability analysis. Retain the namespace
  conservatively when the receiver escapes or its property is unknown.
- Reuse the shared TypeScript syntax helpers and the existing rules for
  export names, unknown uses and source-preserving blanks. Keep unrelated
  declarations removable for known property reads and receiver-free calls.
- In `tests/issue-9577-functions-nothing-reaches.test.ts`, exercise the
  shortened sources and run the actual Wasm for ordinary and spread calls
  on standalone and linear. Include a control where the receiver is absent.

## Acceptance

Both calls return 9 on both targets without an extra source reference to
`x`. A statically known read of `this.x` still allows an unrelated export
to be removed. Existing namespace-call and declaration pruning tests pass.

## Result

The reachability worklist distinguishes a member read from a call with the
namespace as receiver. Both the imported name and a callee's own `this`
use the same member lookup. Calls follow export aliases, parameter defaults
and captured receivers in arrows. A detached method contributes no receiver
edge. A computed key, an escaped receiver or a callable with an unknown
value uses the existing conservative rule for the whole namespace.

Both Wasm targets now return 9 for both calls. The control with a separate
`ns.x` read produced byte-identical Wasm on each target before and after the
fix. The declaration and prepared namespace tests passed. A store check
walks from each identifier to its assignment, avoiding repeated walks over
the other targets in a destructuring assignment.
An independent review compared the observable results of 48 original and
shortened module graphs as native ESM in Node, with no discrepancies.

The combined check with #8620 also preserved the Zod binary and its three
sample results. One additional test of the performance report for
`eval(t).x` failed on the initial base and on this change with an identical
report containing an internal name. The updated base already includes
the independent fix in `abec1caf21e491` (#10218).
