---
id: 8176
title: "IR path: the Prepared closure loads no legacy codegen module, and a gate keeps it so"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: ir, compiler, ci
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
depends_on: []
related: [3113, 6797, 6808, 7809]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-19 (#8176): +1 line, import statements only (four contract-leaf imports replace three codegen
  # imports); no code added.
  - src/ir/backend/linear-integration.ts
  # 2026-12-19 (#8176): +1 line, the import of VEC_ELEM_SET_PREFIX that replaces a raw "__vec_elem_set_" literal.
import-cycles-allow:
  - ir->frontend: 15 # 2026-12-19 (#8176): ir/self-hosted-ir.ts takes over the import of frontend/builtins/build-ir.ts that codegen/stdlib-selfhost.ts held; the edge moves with the context-free half, it is not new
---

# #8176 — the Prepared path stops loading `src/codegen/`

Child 1 of [#8177](./8177-ir-path-modularization.md).

## Problem

Measured on main 3cdc3d84 (2026-12-19, value-import graph from `compiler/ir-program-driver.ts` and
`compiler/ir-program-presentation.ts`): the Prepared path's module closure is 2,211 files / 938k lines and contains
1,169 of the 1,182 files under `src/codegen/`. Eight import statements in five files cause all of it:

| importer | imported from `src/codegen*` | what it actually needs |
|---|---|---|
| `ir/from-ast.ts` | `dyn-ops.ts`, `ir-native-map.ts` | ten helper **names** (string constants) |
| `ir/from-ast.ts` | `statements/control-flow.ts` | `evaluateConstantCondition`, a pure AST predicate |
| `ir/fmod-selection.ts` | `fmod.ts` | two helper names |
| `ir/i32-pure-bitwise.ts` | `function-body.ts` | a re-export of `ir/analysis/i32-coerced-locals.ts` |
| `ir/math-runtime-providers.ts` | `math-helpers.ts`, `func-space.ts` | `lowerMathLibraryFunction` for `f64LeafBody`; the other two functions of the file take a `CodegenContext` and only `integration.ts` calls them |
| `compiler/output.ts` | `codegen-linear/c-abi.ts` | the Linear target's C-ABI wrappers (intended) |

The existing ratchets do not see this: `check:ir-layering` counts import lines per file under `src/ir/` (hybrid and
Prepared alike), `check:import-cycles` counts cycles. Neither asks what the Prepared entry modules load.

## Implementation Plan

Target structure: a name or pure helper both pipelines read lives below both; a module that takes a
`CodegenContext` is not imported by a module the Prepared path loads.

- Helper names both pipelines read get one definition in a `src/shared/contracts/` leaf per concern, and every
  reader imports the leaf: `IR_DYN_METHOD_CALL_0/1_FN` and `IR_DYN_STRING_REPLACE_FN` join
  `dynamic-call-helpers.ts`; `native-map-adapters.ts` (`IR_NATIVE_MAP_*_FN`), `number-remainder-helpers.ts`
  (`FMOD_FN`, `FMOD_EARLY_MAGNITUDE_FN`) and `vector-store-helper.ts` (`VEC_ELEM_SET_PREFIX`) are new. The
  definitions leave `dyn-ops.ts`, `ir-native-map.ts`, `fmod.ts`, `vec-elem-set.ts` and `codegen-linear/runtime.ts`
  (a second `FMOD_FN`); the raw literals in `ir/runtime/number-remainder-callables.ts` and
  `ir/backend/linear-integration.ts` read the names. `dyn-ops.ts` and `fmod-selection.ts` drop re-exports nobody
  imports.
- `src/shared/constant-condition.ts`: `evaluateConstantCondition` moves out of `codegen/statements/control-flow.ts`
  unchanged; `control-flow.ts`, `expressions/misc.ts` and `from-ast.ts` import it.
- `src/ir/self-hosted-ir.ts`: the context-free half of `codegen/stdlib-selfhost.ts` (build a self-hosted
  `IrFunction`, memo, provider attachment, `lowerMathLibraryFunction`) moves unchanged. `stdlib-selfhost.ts` keeps
  the half that registers into a `CodegenContext`. `codegen/math-helpers.ts` loses its re-export, and
  `stdlib-selfhost.ts` its re-export of `SelfHostedFuncDef` (readers import `frontend/builtins/contracts.ts`).
- `f64LeafBody` moves from `src/ir/math-runtime-providers.ts` into its only caller, `ir/program-f64-leaves.ts`.
  `math-runtime-providers.ts` keeps the two functions that take a `CodegenContext` (only `integration.ts` calls
  them) and so leaves the closure.
- `isNativeMapCarrierAdapter` moves from `codegen/ir-inline.ts` to `codegen/ir-native-map.ts`, beside the adapters
  it names, so `ir-inline.ts` needs no helper name.
- `ir/function-object-lowering.ts` imports the three `IR_DYN_CALL_*` names from `shared/contracts` itself. Its
  context received them as a `symbols` field only because `from-ast.ts` used to read them from codegen; the field
  and its one initializer go.
- `ir/i32-pure-bitwise.ts` imports `collectI32CoercedLocals` from its real module.
- `scripts/check-prepared-closure.mjs` + `pnpm run check:prepared-closure` + CI step (lane `ir`): the closure
  holds no module under `src/codegen/`, and of `src/codegen-linear/` only the two listed C-ABI modules. No ratchet,
  no grant. It reuses `buildGraph` of `check-import-cycles.mjs`, so both gates agree on what an edge is.

Not in scope: type-only imports of `CodegenContext` (erased, load nothing), the hybrid modules in `src/ir` the
closure still reaches (`select.ts` through `source-dynamic-contracts.ts`; child 2 of #8177), the TypeScript frontend
edge of `self-hosted-ir.ts` (#7809).

Acceptance criteria:

- `pnpm run check:prepared-closure` passes, and fails on a synthetic tree that imports codegen
  (`tests/issue-8176-prepared-closure-gate.test.ts`).
- Prepared output is byte-identical: `scripts/prepared-byte-identity.mts` prints the same 805 lines on base and head.
- Code quality: every moved declaration is moved verbatim, no compatibility re-export is left behind, and no
  helper name is defined twice.

## Result

- Closure: 2,211 → 940 modules; none under `src/codegen/` (gate output, 2026-12-19, head of this branch on main
  400258b4).
- `scripts/prepared-byte-identity.mts` on main 400258b4 and on this branch: identical output for all 805 proving
  programs (748 `bytes`, 29 `refused`, 28 `threw` rows on both sides).
- `check:ir-layering`: 89 import lines across 10 files (baseline 96).

## Review (fresh-context, adversarial, 2026-12-19)

No blocker. Fixed: the single names leaf mixed four concerns (now one leaf per concern); `FMOD_FN` was still
defined in `codegen-linear/runtime.ts` and two raw literals repeated moved names; two re-exports without a need
(`fmod-selection.ts`, `SelfHostedFuncDef`); the stale stage-1 paragraph in the `stdlib-selfhost.ts` header; the gate
reported one import per first-reached module instead of every import that enters `src/codegen/`; an orphaned doc
comment and an export without an importer in `self-hosted-ir.ts`. Rebutted: naming both entry modules as roots is
redundant today (the presentation imports the driver) but keeps the gate independent of that. Known limits of the
gate, shared with `check:import-cycles`: a non-literal `import()` specifier and non-`.ts` modules are not followed
(neither occurs in the closure).
