---
id: 8467
title: "Prepared IR path: a standalone program sees the DOM's global names"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: checker
goal: ir-full-coverage
sprint: current
related: [2528, 2736, 8436]
---

# #8467 — `let closed = g();` is a boolean, `var toString` clashes

## Problem

The checker loads the default library with the DOM (`defaultLibNameForPlatform`, `src/checker/index.ts`), unless the platform is
`node` or `deno`. A standalone program has no DOM, but the library declares 867 global values for it: `name`, `closed`, `status`,
`event`, `length`, `top`, `toString` and so on. A program's own `let closed` or `var toString` in a script merges with that declaration
and takes its type. No rule of the program asks for this; it is the historical default.

## Implementation Plan

1. A third library beside those with and without the DOM (`src/checker/index.ts`): ECMAScript's part and the `console` of the standalone
   realm. `AnalyzeOptions.platform: "none"` selects it, in the function that chooses the library.
2. The Prepared entry (`src/test262/test262-prepared-entry.ts`, `analyze`) passes it for the target standalone, unless the caller names a
   platform.
3. An unresolved name is no early error: a dead binding that holds one is dropped all the same (`src/test262/prepared-dead-bindings.ts`),
   and TypeScript's code for `document`, 2584, is a warning like those for every other unresolved name (`UNRESOLVED_NAME_DIAG_CODES`).
4. `window`, `self`, `global`, `print`, `$262` and `Temporal` are names a standalone realm does not hold
   (`STANDALONE_ABSENT_GLOBAL_NAMES`), so an undeclared read of one is unresolvable too (`isUnheldGlobalName`).
5. The ordinary pipeline keeps the DOM library: its standalone lane compiles DOM programs against a host's capabilities (#8169).

Prepared programs for the targets `wasi` and `linear` keep the DOM library. `import.meta.url` loses its type, which is a warning only.
The timers get no declaration: a realm without a host has none (`HOST_ONLY_GLOBAL_NAMES`).

**Code quality.** One choice of library in the function that owns it, asked by the incremental language services too; no list of DOM names anywhere.

## Acceptance criteria

- `let closed = g();` with a generator `g`, `var length = "ab"` and `function open() {}` in a script agree with node; a DOM name that
  is not declared is a ReferenceError.
- No pass lost among the test262 files that name one of the 867.
- 813 control files keep their bytes, or each change is explained.

## Result

2026-12-22, main `b8631823f1`, `prepared-census.mts --harness real`:

| Files | Before | After |
|---|---|---|
| 325 files that name one of the 867 | 59 pass | 70 pass, none lost |
| 813 control files over all editions, 106 of them negative tests | 707 compile | the same 707 binaries |

12 more compile and stop at another gap: seven `symbol-tag-*-builtin.js`, which call `toString()` of a value of a further kind, and five others.

Points 3 and 4 of the plan, against the branch before them (`e859e7aee7`): the same 707 binaries. The ordinary pipeline, 101 programs: the same results,
messages and bytes; with `platform: "node"` code 2584 becomes a warning, bytes and success stay.
