---
id: 10186
title: "Remove the bytecode interpreter and the Porffor and bytecode experiments"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
language_feature: compiler-internals
goal: ir-full-coverage
related: [8180, 2928, 1584, 3101, 10117]
assignee: "ttraenkler/claude-cleanup"
origin: "Project lead, 2026-12-27 16:43Z: delete both (replaces the decision of 2026-12-19 in #8180 to keep them)"
---

# #10186: Remove the bytecode interpreter and the experiments

`src/interp` (6,415 lines) interpreted JavaScript at run time, for `eval` and `new Function`. `src/experimental` (4,884
lines) held two trial backends, one for Porffor and one that writes bytecode for a small virtual machine. Nothing that
ships imported either; only tests did.

## Implementation Plan

- Delete both folders, the tests that test nothing else, and the gate that kept `src/experimental` apart (#8180).
- `src/ir/analysis/backend-legality.ts`: the two trial backends leave `IrBackendKind`; `backends` of an operation row
  names linear memory only.
- `src/ir/core/number-operators.ts`: the column `experimental` goes.
- `src/ir/lowering/binary-instructions.ts`: ToInt32 had a second algorithm for Porffor. It goes, with its scratch local.
- What the dead-code gate then finds: the target-neutral memory plan (`linear-memory-plan.ts`, `linear-string-runtime.ts`,
  their contracts), the interface `ModuleAssembler`, which only the Porffor backend implemented (its design stays in
  #3029), and two helpers.
- Tests that used a trial backend for one of their cases ask the same of linear memory or WasmGC where the rule still
  exists.

**Acceptance criteria**

- The same bytes for the proving programs (`scripts/prepared-byte-identity.mts`).
- No name of a removed backend in a type or a branch of `src/`.
- Quality: no parameter, table column or branch stays that only a removed backend needed, except the type parameter of
  the output (below).

## Result

- 805 programs give the same output as on main `94cd5c669e`: 779 the same bytes, 26 the same refusal or error.
- The tests changed here pass, `tests/issue-9373-number-operators.test.ts` among them, of which 11 cases failed on main:
  its list of operators with one operand and of JS operators was older than the table.
- `tests/issue-3954-phase3-nonjs-domain.test.ts` runs its program as WebAssembly instead of on the removed machine.
- Issues 1584, 2928, 2929 and 4137 planned work on the interpreter and are closed.

## Not part of this

- The lowering still takes the type of its output as a parameter (`BackendEmitter<S>`, `requireInstrSink`), though every
  emitter writes an array of instructions now.
- The submodule entry `vendor/Porffor`, `WORKFLOW.porffor.md` and the measurements under `docs/ir/porffor-*.md`.
