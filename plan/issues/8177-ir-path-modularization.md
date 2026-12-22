---
id: 8177
title: "IR path: make the Prepared path self-contained and modular (parent)"
status: in-progress
created: 2026-12-19
updated: 2026-12-19
priority: high
horizon: l
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir, compiler
sprint: current
goal: architecture
assignee: ttraenkler/claude-ir-structure
depends_on: []
---

# IR path: self-contained and modular

Parent of the structure work the project lead approved on 2026-12-19, after a review of the Prepared whole-program
path on main 3cdc3d84 (import graph and declaration reachability, scripts in the project's `ir-review/` folder).
This file only lists the children.

Measured on 3cdc3d84 (2026-12-19):

| finding | figure |
|---|---|
| module closure of the Prepared entry modules, value imports | 2,211 files / 938k lines |
| the same closure without the eight imports into `src/codegen*` | 934 files / 270k lines |
| `src/ir` code only the ordinary (hybrid) pipeline reaches | 44k declaration lines (`select.ts`, `integration.ts`, …) |
| code only tests reach | 4.7k lines `src/ir/backend`, 4.1k `src/backend/wasmgc`, 2.3k `src/runtime/wasmgc` |
| flat `.ts` files directly in `src/ir` | 309, of which 238 on the Prepared path |
| largest units | `from-ast.ts` 16.9k lines, `lowerIrFunctionBody` 3,466, `IrFunctionBuilder` 2,212 |

## Children, in order

1. [#8176](./8176-prepared-closure-without-legacy-codegen.md): cut the imports from the Prepared path into
   `src/codegen/` and gate the closure.
2. Move the code only the ordinary pipeline uses out of `src/ir` (move, not rewrite).
   - a. [#8178](./8178-ir-bridge-out-of-src-ir.md): 36 files of glue into the legacy compiler move to
     `src/legacy/ir-bridge/`.
   - b. [#8179](./8179-ir-selector-out-of-src-ir.md): extract what Prepared code uses out of `select.ts` and five
     smaller mixed files, then move the selector and the Linear glue to `src/legacy/ir-bridge/` too.
3. [#8180](./8180-side-backends-to-src-experimental.md): the Porffor and bytecode side backends move to
   `src/experimental/` (lead decision: keep, do not delete). Unwired native building blocks stay in their layers.
4. [#8181](./8181-ir-topic-subdirectories.md): 202 flat `src/ir` files move into 17 topic sub-directories; the entry
   points and the 38 re-export files stay at the top.
5. Split the three largest units by concern.
   - a. `from-ast.ts` (#8182, prepared; waits until the open PRs that edit the file have landed).
   - b. [#8447](./8447-split-lower-ir-function-body-into-instruction-families.md): `lowerIrFunctionBody` hands its
     instruction arms to family modules under `src/ir/lowering/`.
   - c. `IrFunctionBuilder`.

Children 2–5 get their own issue when they start. Each is a move or a split without a behaviour change: the proof
is byte identity of the Prepared proving programs (`scripts/prepared-byte-identity.mts`) on base and head.
