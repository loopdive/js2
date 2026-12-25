---
id: 8991
title: "A module that holds only function declarations cannot use built-ins or its functions as values on the IR path"
status: wont-fix
completed: 2026-12-24
duplicate_of: 8855
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
language_feature: modules
goal: ir-full-coverage
sprint: current
related: [8937, 8992]
---

# #8991 — a module of only function declarations cannot use built-ins or its functions as values

**Duplicate.** The same problem as #8855, which PR 8836 fixes. The cases below stay as test input for that fix.

## Problem

Found by the npm release thread and checked on 2026-12-24 (main `6d5c829af`). On the Prepared path, on WasmGC and linear memory,
these modules go wrong when no module of the program has a top-level statement:

| Module | Result |
| --- | --- |
| `function g(n) { return String.fromCharCode(n); }` | trap `unreachable` when `g` runs |
| `function r(a) { return a + 1; } function s() { const f = r; return f(1); }` | refused: `identifier "r" is not in scope in s` |
| `function r(a) { return a + 1; } function s() { return [1, 2].map(r); }` | refused, same message |
| `function r(a, b) { return a * 10 + b; } function s() { const l = [1, 2]; return r(...l); }` | refused: `a direct call has a spread argument of a length only run time knows` |

One statement such as `let x = 1;` in the same module makes all four right. A library file with only functions is an ordinary
module, so this matters for the npm package.

- **Built-ins:** a statement in another module of the program is enough for `String.fromCharCode`. A class declaration in the
  module is enough too. An empty statement (`;`) is not.
- **Function values:** a statement in another module is not enough. The module that declares the function needs its own.
- `Math.max`, `JSON.stringify`, `Object.entries`, `new Set`, `TypeError` and a regular expression are right without a
  statement.

The `fromCharCode` case is the worst one: the compile reports no refusal, and the program stops when it runs.

## Cause

Not traced. The likely reason is that the module has no `module-init` unit: `sourceOwnsModuleInitUnit`
(`src/ir/modules/module-init.ts`) answers false for it, and the set-up of built-ins and function values belongs to that unit.

## Implementation Plan

- Trace which step sets up the function values and the `String` constructor, and confirm that it is skipped without a
  `module-init` unit.
- Let the program own that set-up when a function needs it, whether or not a module has statements. The selector and
  `identity.ts` share `sourceOwnsModuleInitUnit`, so the rule changes there and nowhere else.
- Do not add a hidden statement to the source: the `ir: true` option of the package does that for now, and it can go after this.

## Acceptance criteria

1. The four modules answer as Node does on both backends, in one file and imported by another.
2. A program that needs no such set-up keeps its bytes.
3. The rule for who owns a `module-init` unit stays in one place.
