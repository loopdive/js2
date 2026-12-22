---
id: 8467
title: "Prepared IR path: a standalone program sees the DOM's global names"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: checker
goal: ir-full-coverage
sprint: backlog
related: [2528, 2736, 8436]
---

# #8467 — `let closed = g();` is a boolean, `var toString` clashes

## Problem

The checker loads the default library with the DOM (`defaultLibNameForPlatform`, `src/checker/index.ts`), unless the platform is
`node` or `deno`. A standalone program has no DOM, but the library declares 867 global values for it: `name`, `closed`, `status`,
`event`, `length`, `top`, `toString` and so on. A program's own `let closed` or `var toString` in a script merges with that declaration
and takes its type. No rule of the program asks for this; it is the historical default.

## Measurement

2026-12-22, main `cf1d8e8887`. 325 test262 files name one of the 867 (303 declare it, 22 only read it). Census of the 325:

| | With the DOM | Without |
|---|---|---|
| pass | 59 | 69 |
| compile error | 241 | 221 |
| fail | 20 | 30 |

Ten more pass, none is lost. `var toString` has the same cause: `symbol-tag-{array,map,set,string}-builtin.js` get past "identifier not in
scope" to their next gap. One file then fails because `console` is not in scope.

Not measured: whether the other files keep their bytes.

## Implementation Plan

1. `defaultLibNameForPlatform` answers with the composite `lib.no-dom.d.ts`, which exists for `node` and `deno`, where the target is
   standalone or WASI. The Prepared entry (`src/test262/test262-prepared-entry.ts`, `analyze`) passes only `platform` today; it passes the
   target too.
2. The names a standalone program does have (`console`, the timers) get their declarations from a small library of
   their own.
3. Output with a JavaScript environment keeps the DOM library and its bytes.

**Code quality.** One choice of library in the function that owns it; no list of DOM names anywhere.

## Acceptance criteria

- `let closed = g();` with a generator `g`, and `var toString = …` in a script, agree with node.
- The 10 files pass; none of the 325 is lost.
- 813 control files keep their bytes, or each change is explained.
