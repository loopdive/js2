---
id: 9181
title: "ir: true: an uncaught error reaches JavaScript with its name and message, and a call runs its promise jobs"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8980, 7453, 8773, 8896, 9059, 9168]
---

# #9181 — errors, promise jobs and program shape of `ir: true`

## Problem

Measured 2026-12-24 on main 886be969e, with `compile(source, { ir: true })`:

- `export function main(): void { throw new TypeError("bad"); }`: the caller gets a `WebAssembly.Exception` without a
  text. Only an export that carries strings or objects rebuilt the error.
- Promise jobs that a function of numbers queued never ran: `main(): void` that calls an async function stops at its
  first `await`.
- `hasMain` was `false` for an async `main`, and `hasTopLevelStatements` was always `true` for a module: both described
  the bridge, not the user's source.
- An error of top-level code has no text, because there is no instance to ask.

## Implementation Plan

- The reader exists: `exceptionKindExport` (#7453) exports `__exn_render_kind`, `__exn_render_char` and `__exn_tag` for
  the test262 harness. It gets slots for the message and for a thrown string, and reads the runtime's own error record, which has no
  prototype in a program that never looks at an error. The slots and names move to `src/shared/contracts/thrown-value-abi.ts`.
- `ir: true` always asks for it. The evaluated start (`started-heap.ts`) leaves the reader out when the code that is left
  has no `throw`, so a function of numbers keeps its size.
- `wrapCompiledExports` reads a thrown value through `src/runtime/thrown-value.ts`. Its `hostError` replaces two copies of
  "name to error class" (`runtime.ts`, `value-bridge.ts`).
- A number export ends with the realm's jobs when the source names promises. The legalization of dynamic values now also
  looks at a function whose only dynamic operation is that run, so the workaround in `run_jobs` goes away.
- `deferTopLevelInit` is passed on, and `hasMain` / `hasTopLevelStatements` come from the user's source.

Acceptance criteria: the tests below; programs without the option are byte-identical; no second reader and no second
table of error classes.

## Result

- `tests/issue-9181-ir-option-errors.test.ts`.
- Sizes with `-O3`: `a + 1` 45 bytes, as before; `throw new Error("x")` 10,620 to 12,025; a class of its own that extends
  Error 43,245 to 43,547; `throw 5`, which held no realm, 49 to 10,860.

Not covered: `throw true`, `throw undefined`, and a thrown symbol, function or object with neither a name nor a message
arrive as `Error: The program threw a value that JavaScript cannot read`. The old codegen's copy of the reader
(`src/codegen/exn-render-kind.ts`) and the harness script keep their own slot numbers.
