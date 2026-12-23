---
id: 8849
title: "A conversion skips a toString or valueOf that is a callable proxy and throws a TypeError"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: proxy
goal: ir-full-coverage
sprint: current
related: [8064, 8338, 8398, 8602]
---

# #8849 — OrdinaryToPrimitive and a method that is a proxy

## Problem

Wrong on main 150b81f6e0 (Prepared path, standalone, WasmGC). Both programs throw a TypeError. In Node both answer `"z"`:

```js
var o = { toString: new Proxy(function () { return "z"; }, {}) };
"" + o;

var f = function () {};
f.toString = new Proxy(function () { return "z"; }, {});
"" + f;
```

A program can catch the error, so this is a wrong result and not a run-time abort.

## Cause

`callIfCallable` in `src/ir/program/ordinary-to-primitive.ts` asks `isCallable`, which is `js.value.is_function` and
answers false for a proxy. The method is then skipped like a value that cannot be called (§7.1.1.1 step 5.b). IsCallable
(§7.2.3) of a proxy whose target is callable is true.

## Acceptance

- The two programs above answer `"z"`, and so do `valueOf` and a proxy of a proxy. An `apply` trap runs.
- A proxy whose target is not callable is still skipped.
- A program without a proxy keeps its bytes.

## Result

PR 8584 (#8602) fixed it before this issue landed: the conversions ask an IsCallable that looks through proxies.
`tests/issue-8849.test.ts` runs the programs above, a proxy of a proxy, an `apply` trap and a proxy that is not callable.
