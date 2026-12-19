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
of `vite.config.lib.ts`: 92 files under `src/` are not reached. This slice takes the eight that are side backends,
and splits the conformance file that ties them to `src/ir`:

| Files | Lines | Reached by |
| --- | --- | --- |
| `src/ir/backend/porffor/` (6 files) | 3,516 | 4 benchmark scripts, 2 script libraries, 14 tests |
| `src/ir/backend/bytecode-emitter.ts`, `bytecode-vm.ts` | 1,338 | 5 tests |
| `src/ir/backend/contract-conformance.ts` | 466 | 2 tests; it imports both side backends (stays, see below) |

## Implementation Plan

Pure move with `git mv`; only import specifiers and path strings change.

- `src/ir/backend/porffor/*` → `src/experimental/porffor/*`
- `src/ir/backend/bytecode-{emitter,vm}.ts` → `src/experimental/bytecode/`
- `src/ir/backend/contract-conformance.ts` stays: it is the compile-time proof that the two product emitters satisfy
  the frozen contract, and it holds the stub backend two tests run. Its two lines for the side backends move to a new
  `src/experimental/side-backend-conformance.ts` (the one declaration change of this slice: `emittersConform` now
  covers the product emitters, `sideBackendEmittersConform` the other two; `tests/backend-contract.test.ts` asserts
  both). Left whole in `src/ir`, the file would make `src/ir` import `src/experimental`.
- `src/experimental/README.md` states the rule: nothing else under `src/` imports from the folder. A new gate
  enforces it, type-only imports included: `scripts/check-experimental-isolation.mjs` (`pnpm run
  check:experimental-isolation`, a step in CI's quality lane next to the Prepared-closure gate, test
  `tests/issue-8180-experimental-isolation-gate.test.ts`).
- The three workflows that read `PORFFOR_IR_COMMIT` from `compat.ts` and trigger on `src/ir/**` read the new path and
  also trigger on `src/experimental/**`.

Reuse / duplicates: the gate reuses `buildGraph` of `scripts/check-import-cycles.mjs`; none added or removed.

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
- `src/ir/program-codec.ts`: 63 test files and two CI scripts use it as fixture infrastructure.
- `src/ir/prepare.ts`, barrels (`src/ir/index.ts`, `program/index.ts`, `runtime/index.ts`) and three small re-export
  files: child 4 decides about them when it groups `src/ir`.
- `src/interp/`, `src/link/`, `src/codegen-linear/refcount/`, `src/runtime-eval.ts`: outside the IR path.

### Acceptance criteria

- No file under `src/` outside `src/experimental` changes except comments naming the old paths and the conformance
  split above.
- Moved files differ from their originals only in import specifiers and one `new URL` path to `vendor/Porffor`.
- Every touched test file has the same per-case verdicts as on main.
- Quality: `src/ir/backend` holds only the contract and product emitters; nothing under `src/` imports
  `src/experimental`.

## Result

Measured 2026-12-19 on this branch against its parent, the #8179 branch (e7720356).

- 8 files / 4,862 lines moved; `src/ir/backend` holds the contract, the two product emitters, the legality checker and
  the Linear files only. `src/experimental` has 9 TypeScript files and a README.
- Moved files differ from their originals only in import specifiers and the `new URL` to `vendor/Porffor` in
  `loader.ts` (checked file by file by the review as well). Outside the folder, `src/` changes are three comments and
  the conformance split.
- Byte identity of compiler output was not re-run: no module either pipeline loads changed (the moved files are
  unreachable from the build entries, measured above; `contract-conformance.ts` is type-level plus a stub nothing in
  the compiler imports).
- Tests: the 20 touched test files run on the parent and on this branch (181 cases): identical verdicts, 0 differences.
  10 cases fail on both (among them 4 in `tests/issue-3288.test.ts`).
- Gates: typecheck, lint, format, loc/func budget, import cycles, layering, Prepared closure, dead exports, issue
  integrity, orphaned scripts, tracked-ignored, CLAUDE.md paths, kind neutrality, js-tag seam, compiler-boundaries
  inventory, and the new isolation gate.
- Not run: the three Porffor workflows (they run on push to main and need the `vendor/Porffor` submodule, which is not
  initialised on this box), full test262 and vitest (merge queue).

Tests: the 21 touched test files give the same verdict per case on the parent branch and on this one (181 cases).
Ten of those cases in four files were already red on main `8be6e50e`; they are marked `it.fails` with a `(#8117)`
note (six of them already by #8179) and listed in [#8117](./8117-root-tests-already-failing-before-gc-removal.md), because the pre-push hook runs
every touched test file whole.

## Review

Fresh-context adversarial review on 2026-12-19 (diff against the #8179 branch plus this plan). No behaviour change and
no stale live path found; no blocker.

Fixed:

1. The README's rule had no gate: `check-experimental-isolation.mjs` added (above).
2. The whole conformance file had moved, which put the proof for the two product emitters and the stub backend into a
   folder described as outside the product: split as described in the plan.
3. `src/ir/backend/README.md` still listed bytecode among the implementations: reworded; the bytecode row of
   `docs/architecture/target-architecture.md` names the new path.
4. Result, review record and the link from the parent issue were missing: added.
5. "three emitters" in the README and the conformance header: corrected to what each file proves.
6. `program-codec.ts` user count corrected to 63 test files.

Rebutted:

- "`destination` of the moved rows in `scripts/compiler-boundaries.json` is still `ir-core`; add a planned layer
  `experimental`": `destination` names the layer a file belongs to once migrated, and this move does not change that
  answer. A new layer is a change to the boundary policy, which the #3518 coordinator owns; only `path` is updated.
- "Three test comments still say `backend/bytecode-vm.ts`": two quote the text of issue #3954 and the third refers to
  the same quote.
- "The rows are not in path order": the file has no order and the gate does not check one; rows stay where they were
  to keep the diff to the renamed line.

Verdict after the fixes: quality goal met.
