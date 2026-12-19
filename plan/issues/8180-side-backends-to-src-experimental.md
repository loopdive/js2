---
id: 8180
title: "IR path: the Porffor and bytecode side backends move to src/experimental"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir, ci
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
depends_on: [8179]
related: [3288, 1715, 3029]
loc-budget-allow:
  # 2026-12-19 (#8180): src/ir/backend/porffor/assembler.ts (1,516 lines) moved, not new code; +5 lines are import
  # statements the formatter re-wraps because the relative paths got longer.
  - src/experimental/porffor/assembler.ts
func-budget-allow:
  # 2026-12-19 (#8180): moved with src/ir/backend/bytecode-vm.ts, body unchanged.
  - src/experimental/bytecode/bytecode-vm.ts::runProgram
---

# #8180 — side backends leave `src/ir` for `src/experimental`

Child 3 of [#8177](./8177-ir-path-modularization.md). Builds on [#8179](./8179-ir-selector-out-of-src-ir.md).

## Problem

`src/ir/backend` holds the backend contract and the two product emitters next to two side backends that no shipped
entry point reaches: the Porffor backend (#3288; benchmark scripts and three CI workflows use it) and the bytecode
emitter and VM (#1715; only tests use it). A reader of `src/ir/backend` cannot tell product code from proof-of-concept
code. Project-lead decision 2026-12-19: keep such code, in an `experimental/` folder.

Measured 2026-12-19 on the #8179 branch (e7720356), import graph with value and type edges from the six build entries
of `vite.config.lib.ts`: 92 files under `src/` are not reached. This slice takes the nine that are side backends:

| Files | Lines | Reached by |
| --- | --- | --- |
| `src/ir/backend/porffor/` (6 files) | 3,516 | 4 benchmark scripts, 2 script libraries, 14 tests |
| `src/ir/backend/bytecode-emitter.ts`, `bytecode-vm.ts` | 1,338 | 5 tests |
| `src/ir/backend/contract-conformance.ts` | 466 | 2 tests; it imports both side backends |

## Implementation Plan

Pure move with `git mv`; only import specifiers and path strings change.

- `src/ir/backend/porffor/*` → `src/experimental/porffor/*`
- `src/ir/backend/bytecode-{emitter,vm}.ts` → `src/experimental/bytecode/`
- `src/ir/backend/contract-conformance.ts` → `src/experimental/contract-conformance.ts`. It is the type-level proof that
  all three emitters satisfy the contract, so it imports the two side backends. Left in `src/ir`, it would make
  `src/ir` import `src/experimental`.
- `src/experimental/README.md` states the rule: nothing else under `src/` imports from the folder.
- The three workflows that read `PORFFOR_IR_COMMIT` from `compat.ts` and trigger on `src/ir/**` read the new path and
  also trigger on `src/experimental/**`.

Reuse / duplicates: none added or removed; no declaration changes.

### Not in this slice, and why

The measurement lists more code only tests reach. It stays where it is:

- 11 files in `src/backend/wasmgc/resources/` (`native-object-realm.ts`, `native-mixed-object-access.ts`, …), 10 body
  files in `src/runtime/wasmgc/values/`, and `src/ir/program/native-prototype-requirements.ts`,
  `prepared-native-async-frame-plan.ts`: `scripts/compiler-boundaries.json` lists them with state `clean` as members of
  the active layers `backend-wasmgc`, `native-runtime` and `ir-program`, several as named layer entries. They are
  finished pieces of the target architecture that are not wired yet, not experiments. Moving them needs a project-lead
  decision (asked in the thread).
- `src/ir/analysis/allocation-evidence/{census,metadata,verify}.ts`: three of five files of one folder that is a root
  of the active `ir-analysis` layer; the other two are in the product.
- `src/ir/program-codec.ts`: 65 tests and two CI scripts use it as fixture infrastructure.
- `src/ir/prepare.ts`, barrels (`src/ir/index.ts`, `program/index.ts`, `runtime/index.ts`) and three small re-export
  files: child 4 decides about them when it groups `src/ir`.
- `src/interp/`, `src/link/`, `src/codegen-linear/refcount/`, `src/runtime-eval.ts`: outside the IR path.

### Acceptance criteria

- No file under `src/` outside `src/experimental` changes except comments naming the old paths.
- Moved files differ from their originals only in import specifiers and one `new URL` path to `vendor/Porffor`.
- Every touched test file has the same per-case verdicts as on main.
- Quality: `src/ir/backend` holds only the contract and product emitters; nothing under `src/` imports
  `src/experimental`.

## Result

(filled in after verification)
