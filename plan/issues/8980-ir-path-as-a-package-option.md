---
id: 8980
title: "The npm package offers the IR path as an option"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: feature
area: api
language_feature: n/a
goal: ir-full-coverage
sprint: current
related: [8932, 8937, 7354]
loc-budget-allow:
  - src/index.ts
  - src/cli.ts
  - src/ir/from-ast.ts
import-cycles-allow:
  # 2026-12-24 (#8980): index.ts loads ir-option/compile.ts on demand, and the Prepared entry that one calls hands
  # programs of the ordinary path back to index.ts. The import is dynamic, so no module waits for another at load time.
  - sccCountOver1: 6
---

# #8980 — the npm package offers the IR path as an option

## Problem

`compile()` of the package uses the ordinary pipeline, which gives wrong answers for the everyday programs of #8937. The
Prepared path gets them right, but only the test and benchmark tools can start it. The project lead decided on
2026-12-24 that 0.72.0 offers it as an option; the ordinary path stays the default.

By itself the Prepared path refuses an export with a string, array, object or BigInt in its signature, and most typed
TypeScript functions.

## Implementation Plan

- `ir: true` in `compile`, `compileMulti`, `compileFiles` and `compileProject`, `--ir` in the CLI.
  `src/ir-option/compile.ts` is loaded on demand, so the default path loads nothing more.
- TypeScript is checked as before, then compiled as JavaScript.
- The value bridge of #8932 is reused with its helpers, wrappers and JavaScript driver. The Prepared path exports number
  functions only, so `src/value-bridge-handles.ts` gives each crossing value a number, its place in a table that the
  driver empties after the call. Two generated sources join the program: the table and helpers in JavaScript, and a typed
  entry.
- `src/ir-option/javascript-program.ts` makes the JavaScript form of the program and leads the places of errors back to the
  TypeScript source.
- Promise jobs ran only when the program's start ended. The bridge calls one reserved name that the IR lowers as the run
  of the realm's job queue (`src/ir/realm/run-realm-jobs.ts`).
- A function that cannot be compiled becomes a warning. A run that reaches an unsupported operation throws an error that
  says so.

Budget grants: an option and its dispatch in `src/index.ts`, one flag in `src/cli.ts`, one call in `from-ast.ts`; the code
itself is in its own modules.

Acceptance: the calls of `tests/issue-8932-value-bridge.test.ts` and the programs of #8937 give what Node gives with
`ir: true`; the default path's output does not change. Code quality: no second set of helpers or driver.

## Result

`tests/issue-8980-ir-option.test.ts` holds 26 programs of the #8937 table, on `standalone` and `linear`. A tagged template
and `JSON.stringify` of a `Date` stop with an error.

Found on the way: in a Prepared program without any top-level statement, a function that calls a static built-in such as
`String.fromCharCode` traps with `unreachable`, because the realm is never set up. So do a spread call of a declared function and a read of one as a value: such a module has no
place for function values. `javascript-program.ts` gives each module of declarations only one statement.

`-O3`, Node 22, 2026-12-24, on a 4-core VM (best of 3):

| Program | default | `ir: true` | `ir: true`, linear |
| --- | ---: | ---: | ---: |
| size of the module | 3,676 B | 70,635 B | 111,118 B |
| `fib(30)` | 3 ms | 25 ms | 25 ms |
| 2 x 10^7 loop with `%` | 190 ms | 214 ms | 215 ms |
| sieve to 10^6 | 19 ms | 47 ms | 57 ms |
| string of 200,000 characters, built and read | 9 ms | 60 ms | 33 ms |
| 5 x 10^6 `Uint32Array` updates | 91 ms | 809 ms | 813 ms |

Limits are listed for users in `docs/cli.md` under `--ir`.

## Review

A reviewer with fresh context got the diff and this plan, and found 14 problems. All are fixed, each with a test or a
check by hand:

- booleans arrived as numbers; exports with rest parameters or `arguments` trapped; anonymous default exports,
  re-exported types and exports named by a reserved word failed;
- `wasi`, `.cts`, `wit`, `link`, `utf8Storage` and `sourceMap` failed late or were ignored; they are refused at once;
- values stayed in the table while any promise was open, or after a throw; a stack overflow was reported as an
  unsupported operation;
- errors pointed at the JavaScript form; `define` was applied after the type check; the severity rule was a copy;
- quality: `lowerRunRealmJobs` sat in the module-init lowering, `handleBridge` was one long function, `bridgedExports`
  had a flag for a second caller. Each is split.
