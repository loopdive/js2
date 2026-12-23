---
id: 8660
title: "`NaN`, `Infinity` and `undefined` as bindings on the Prepared path: writes, `delete` and `var`"
status: done
completed: 2026-12-23
created: 2026-12-22
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: global-environment
goal: ir-full-coverage
sprint: current
related: [8466, 8403, 8300, 7354]
assignee: "ttraenkler/claude-es5"
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-23 (#8660): +3 lines, one more clause in the arm of lowerVariableDeclaration that takes a var whose binding
  # is elsewhere; the rule itself lives in module-init-vars.ts.
---

# `NaN`, `Infinity` and `undefined` as bindings on the Prepared path

ES5 residue cluster `C-global-value-bindings`: 12 of its 15 files. Each is refused at select time:

| Refusal | Files |
|---|---|
| `assignment to undeclared identifier "NaN"` (also `Infinity`, `undefined`) | `built-ins/{NaN/S15.1.1.1,Infinity/S15.1.1.2}_A2_T2`, `built-ins/global/10.2.1.1.3-4-{16,18}-s` |
| `delete of "NaN", which names no binding this lowering resolves` | `built-ins/{NaN/S15.1.1.1,Infinity/S15.1.1.2}_A3_T2` |
| `module binding NaN has no exact typed storage: not-direct` | `language/types/number/S8.5_{A4,A10}_T{1,2}`, `language/types/undefined/S8.1_A3_T{1,2}` |

The three names are properties of the global object that are neither writable nor configurable (§19.1). So a write
evaluates its value and then does nothing in sloppy code and throws a `TypeError` in strict code (§6.2.5.6 step 3.c);
`delete` is `false` (§13.5.1.2); a Script's `var` of the name declares nothing (§9.1.1.4.17), and its initializer is
such a write.

The other three files of the cluster replace a writable built-in (`Array = function …`, `Object = 12`,
`Number = 12`). That is a different mechanism (a live built-in global) and is not part of this issue.

## Implementation Plan

`immutableBindingOf` (`src/ir/bindings/const-binding-writes.ts`) already answers which immutable binding a write
target names, and `immutableReference` (`src/ir/lowering/immutable-binding.ts`) already lowers a write to one in every
spelling: plain, compound, update, pattern, loop head. The global constants become its third kind; no write site
changes.

- **`src/ir/bindings/const-binding-writes.ts`**: `"global constant"`, for a name of `GLOBAL_CONSTANTS`
  (`src/shared/ambient-intrinsics.ts`) that no scope below the script's declares. The walk to it passes a `var` of a
  block or a loop head, which is its function's or script's binding, not the block's.
- **`src/ir/analysis/ast-scope.ts`**: `functionBodyBinds` answers for a class static block too, which owns its `var`s
  (§15.7.11); the walk above relies on it.
- **`src/ir/lowering/immutable-binding.ts`**: such a write does nothing in sloppy code, as the write to a function
  expression's own name does, and throws the read-only property's `TypeError` in strict code.
- **`src/ir/modules/module-init-vars.ts`**: `isGlobalConstantVar`: the `var` that declares nothing. `isModuleInitGlobalDeclaration` asks it under the Prepared model, so the storage, the startup plan
  and the resolver agree; `module-init-plan.ts` skips it where it skips the `var` that shares a function's binding
  (`sharesFunctionBinding`).
- **`src/ir/from-ast.ts`** (`lowerVariableDeclaration`): the arm that writes a `var` with a binding elsewhere takes it.
- **`src/ir/bindings/identifier-read.ts`** (`isGlobalUndefinedRead`): the checker merges a Script's `var undefined`
  into the global symbol and answers `unknown`; the read is still of the global. Where an initializer or a `for` head
  gives the name a type, the checker infers it for each read too (a function that returns `undefined` returns a
  number), so only an operand of `typeof` or of an equality is read then, and any other use is refused.
- **`src/ir/objects/delete-lowering.ts`**: the two read kinds of the constants are non-configurable, hence `false`.

### Acceptance criteria

- Correctness: the 12 files pass on the standalone IR path; no pass → not-pass among the neighbours; node agreement for
  sloppy and strict writes in each spelling, `delete`, `var` at the top level and nested, and inner bindings of the
  same names.
- Code quality: one classification decides write, `var` and which binding an `undefined` read names; no new write lowering; no function grows
  past its budget; the ordinary pipeline's output is unchanged.

## Results

Scoped standalone IR run (`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`, quickjs evaluator,
`COMPILER_POOL_SIZE=2`) of 370 files, 2026-12-23: the cluster, all of `built-ins/{NaN,Infinity,undefined,global}`,
`language/types`, `language/expressions/delete`, `language/statements/{variable,const}` without `dstr`, and 60 of
`language/expressions/assignment`.

| Set | Main | This change |
|---|---|---|
| The 12 files of this issue | 0 pass (full run 50739029976, `ad02ecd674a7f`, 2026-12-21) | **12 pass** |
| All 370 files | 280 pass (the same full run) | **303 pass**, no pass → not-pass |

The base is two days older than the change, so the other 11 gains are main's, not this issue's.

36 programs against node: main agrees on 7, this change on 28, none lost. The other eight are refused or stop at a
named abort. A second agent's review (2026-12-23, 156 more programs) found three that answered wrong, a function that
returns `undefined` beside `var undefined = 4`; they are refused now. The ordinary pipeline's bytes are identical on 104 compiles (programs and
`examples/`, `gc` and `standalone`).

Not covered, each refused by name as before: a pattern leaf (`var [NaN] = [1]`) and a `for (var NaN in o)` head.

Found on the way, unchanged here: a Script with `function NaN() {}` runs, where GlobalDeclarationInstantiation throws
(§16.1.7, CanDeclareGlobalFunction).

Corrected with the merge into #8582 (2026-12-23): an import named `undefined`, `NaN` or `Infinity` was taken for the
global constant, so `import { q as undefined }` made `undefined === 7` false where `q` is 7. The names a file declares
include its imports now.
