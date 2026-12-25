---
id: 9424
title: "Land guardKeys, freezeBuiltIns and SES in one merge-queue entry"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: process
area: ci
goal: dev-velocity
related: [9190, 9262, 9315, 9324, 9420]
loc-budget-allow:
  - src/cli.ts
  - src/index.ts
  - src/ir/builder.ts
  - src/ir/from-ast.ts
---

# #9424: land `guardKeys`, `freezeBuiltIns` and SES in one merge-queue entry

## Problem

The three pull requests that guard a program against its own packages change the same options, the same compile
function and the same runtime tables, and they conflict with the modules of #9420.

## Implementation Plan

- Merge the heads of the pull requests, unchanged, into a branch on top of #9420, and resolve each conflict in its merge
  commit.
- Acceptance: typecheck, lint, the ratchets and every root test file the branch changes pass on the final state, and a
  sample of test262 loses no verdict against main.

## Result

| Pull request | Contains | What it does |
| --- | --- | --- |
| 9177 | 9110 | `freezeBuiltIns`: no code of a program can change a built-in (#9190, #9262) |
| 9201 | | `guardKeys` takes a method name that every call of a function spells (#9324) |
| 9231 | | `lockdown` and `harden` by `import "ses"` (#9315) |

What the merges themselves changed, beyond a plain union of both sides:

- **The freeze in a graph of modules that await** (#9209) stands in the instantiation of the entry
  (`emitModuleInstantiation`), before the first module runs.
- **One table of compiler calls.** #9315 and main each had a file for the calls a library makes to the compiler.
  `src/ir/realm/compiler-calls.ts` is the one table, and `bridge-calls.ts` is gone. Its names mean nothing in a source
  of the program, which the web trains had lost (`tests/issue-9300-strings-cross-in-packs.test.ts`).
- **`freezeBuiltIns` and the libraries of the web classes, texts and clocks** (#9257, #9339, #9351): one step after the
  last library freezes the globals of all, for one library may add to what another made (`withLibrarySources`).
- **The compiled console library** (#9263) is compiled without these options, so a build that freezes, guards keys or
  has `lockdown` joins the library's text.
- **Types in JavaScript.** Since a module without functions for its host is its own entry (#9354), the checker's errors
  about its types were reported for a program that compiles. The IR path drops them.
- **`lockdown` on the default path.** The check of what a program needs (#9177) did not know the names that SES provides,
  so a program with `import "ses"` was refused there. It takes the library's names now.
- **SES and Node's modules** (#9206): SES joins the program first, then the Node modules it imports.
- `src/ir/program/unmodelled-keys.ts` holds the key-path questions of `dynamic-member-access.ts`, which would have passed
  its size limit.
- **The keys of a built-in** (`js.object.built-in-keys`, #9315) were appended without the conversion to a value, which a
  complete runtime library (#8759) does not validate. No program of #9315's own tests is compiled as such a library.
- **A guarded build has no structs for constructors** (#8948): their analysis does not know that a guarded key misses a
  built-in (`sealedProgramFacts`). A script with such instances is a new case in `tests/issue-9190-guard-keys.test.ts`.
- **The clock** (#9195): a program that may read the time imports it, so the tests of #9190 and #9315 provide one.
- **`src/ir/dynamic/source-dynamic-contracts.ts`** would have passed its size limit. The contracts of a for-in
  (`source-for-in-plans.ts`) and what the checker says about strings (`string-lane.ts`) are modules of their own now.
- **`src/backend/wasmgc/program/native-realm.ts`** would have passed its size limit too. What the features of a program ask
  of the realm's objects is a table (`realm-object-modes.ts`).

## Test262

150 files (Object, Function, Array, Reflect, Proxy, Error, Map; classes, assignments, members, delete, for-in, super) on
the IR path, standalone, against the module train (#9420): 148 pass there and here, no verdict differs.
