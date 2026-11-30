---
id: 7660
title: "A direct eval's write to an exported top-level function is lost"
status: ready
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: runtime-eval
related: [7644, 7645]
---

# #7660 — a direct eval's write to an exported top-level function is lost

## Problem

Found in the release review of [#7644](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7644-eval-push-pull-one-namespace-for-all-modules).
A direct eval can rebind a module's top-level `function f` (`eval("f = function () { … }")`), and the module's
later `f()` calls the new function. For a plain `function f` that works. For `export function f` the write is lost,
and `f()` still calls the original declaration. That holds with one module too, so it predates #7644. Likely cause,
not verified: an exported function is not given the live `__mod_f` binding that eval liveness gives a non-exported
one, so the pull has nowhere to write. Compare #7645, where a module `var` or `let` loses the same write.

## Repros

Measured on 2026-11-28 on #7644 (base: origin/main e22715417c with #7644 merged), `compileMulti`, standalone,
QuickJS, IR path off and on (identical). node runs the same sources as `.mjs`.

| row | sources | node | measured |
| --- | --- | --- | --- |
| SINGLE_EXPORTF | entry: `export function f() { return 1; } export function main() { eval("f = function () { return 2; }"); return f(); }` | 2 | 1 |
| EXPORTF | entry: `import { run } from "./dep"; import { run2 } from "./c"; export function main() { return run() * 10 + run2(); }`; dep: `export function f() { return 3; } export function run() { eval("f = function () { return 4; }"); return f(); }`; c: `export function f() { return 1; } export function run2() { eval("f = function () { return 2; }"); return f(); }` | 42 | 31 |

The same SINGLE_EXPORTF source without `export` on `f` answers 2, as node does. Both rows are pinned as stated
limits in `tests/issue-7644-eval-per-module-scope.test.ts`.

## Acceptance criteria

- SINGLE_EXPORTF answers 2 and EXPORTF 42, on standalone, with the IR path on and off, under QuickJS. Each is pinned
  by a test that fails on main (skipped where QuickJS is not built).
- The ES5 test262 IR gate shows no pass → not-pass. Byte changes are limited to programs with a direct eval.
