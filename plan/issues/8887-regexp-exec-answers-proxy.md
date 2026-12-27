---
id: 8887
title: "A RegExp method stops at a proxy that the program's own exec returns"
status: done
completed: 2026-12-26
created: 2026-12-23
updated: 2026-12-26
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: regexp
goal: ir-full-coverage
sprint: current
related: [8541, 8552, 8868]
---

# #8887 — the answer of `exec` may be a proxy

## Problem

RegExpExec (§22.2.7.1) takes any object from the `exec` of the program. On the Prepared path a proxy is a run-time abort
(`unreachable`), on WasmGC and on linear memory. Found while testing #8552, wrong on main 14e99a97b8 too. Each line of these
aborts and prints in Node what the comment says:

```js
var r = /b/g, left = 1;
r.exec = function () { return left-- ? new Proxy(["m"], {}) : null; };
console.log(r[Symbol.match]("ab").join()); // m

var t = /b/;
t.exec = function () { return new Proxy(["m"], {}); };
console.log(t.test("ab")); // true

var s = /b/;
s.exec = function () {
  return new Proxy(["b"], { get: function (o, k) { return k === "index" ? 1 : o[k]; } });
};
console.log("ab".replace(s, "c")); // ac
```

An ordinary object as the answer works.

## Cause

`EXEC_ANSWERS` in `src/ir/program/dynamic-regexp-test.ts` admits `null`, an object and a function, so `proxy` falls to the
abort (read from the code, not traced).

## Implementation Plan

- Admit `proxy` in `EXEC_ANSWERS`.
- Check every read of the answer after it: `0`, `index`, `length`, the captures and `groups` in `match`, `matchAll`,
  `replace`, `search` and `split` must go through the proxy's traps. The elements do since #8552 (`getIndex`).
- Test: the programs above and a proxy whose traps log, compared with Node on both backends.

## Result

Built in #9624, for a proxy as the receiver of the RegExp methods as well. `tests/issue-9624-staging-gaps.test.ts` compares the
traps with node. The five files `staging/sm/RegExp/{match,replace,search,split}-trace.js` and `toString.js` pass.
