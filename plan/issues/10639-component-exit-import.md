---
id: 10639
title: "A small WASI command reports its uncaught error by name again"
status: done
assignee: ttraenkler/ci-main-red
created: 2026-12-30
completed: 2026-12-30
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: runtime
language_feature: exceptions
goal: test262-conformance
related: [9375, 9442, 9181, 10250]
---
# #10639 — A small WASI command reports its uncaught error by name again

## Problem

Since `12f66bacb` (#9375) the workflow "native-messaging smoke" is red on main: the component of `console.log("hello")` no
longer imports `wasi:cli/exit`.

That commit resolves `console.log` while compiling, where nothing in the program replaces it
(`programAbsences`, `src/ir/dynamic/source-program-facts.ts`). A program that only prints then holds no built-in objects
and no code that throws: 0 `throw` instructions instead of 49, and 3,161 bytes instead of 34,283. A command imports
`proc_exit` where the module has an exception tag or sets its status, so this one needs none. With the new rule switched
off, the import and the old size come back.

The missing import is right. The same change does lose output, on standard error, for other programs:

| Program | `1b99869f7` | `12f66bacb` |
| --- | --- | --- |
| `console.log("a"); throw "plain";` | `plain` | `Uncaught exception` |
| `console.log("a"); new Array(-1);` | `RangeError: Invalid array length` | `TypeError: Invalid array length` |
| `console.log("a"); decodeURIComponent("%");` | `URIError: URI malformed` | `TypeError: URI malformed` |

The status stays 1. The same programs without `console.log` said the wrong text before, too: the report was only right
where the program happened to hold the built-in objects.

## Implementation Plan

- `native-exception-kind.ts`: the reader of a thrown value needs strings and an exception tag, not the realm. Reading an
  object becomes its own function, used where there is a realm.
- `native-realm-error-throw.ts`: without the Error family, throw the runtime's record with the name asked for, as
  `native-raised-error-row.ts` does. The realm's literals gain that name. `ErrorNameValue` loses its unused kind.
- `tests/issue-9442-wasi-0-3-component.test.ts`: a program that prints asks for no `cli/exit`; one that throws and one that
  calls `process.exit` do.

Acceptance: the texts of `1b99869f7` on WasmGC and linear memory, and unchanged code for programs that throw nothing or
hold the Error family. Quality: one reader and one throw, each without a second path for small programs.

## Results

2026-12-30, Wasmtime 52.0.1, each program as module and as component, compiled by `1b99869f7`, `12f66bacb` and this branch:

- Same status and output on all three for a print, an uncaught error, a rejection nobody handles, `process.exit(3)` and
  `process.exitCode`. Module and component agree.
- 36 further programs, among them 16 that replace or delete `console` or its `log`: the branch agrees with `1b99869f7`.
- `tests/issue-10639-errors-without-a-realm.test.ts`: 10 of 10; 8 of them fail on `12f66bacb`.
- The command line gives the same bytes without and with `--cache-dir`, on the first and the second build.
- Sizes in bytes on WASI, before and after: `hello` 3,161 and a class that extends `Error` 61,165 are unchanged; `throw 5`
  6,109 to 6,841; print and `throw "p"` 3,679 to 4,406; `new Array(-1)` 28,851 to 28,932.

Not changed, and the same on `1b99869f7`: `throw {a: 1}` and a call of a deleted `console.log` end in a trap.
