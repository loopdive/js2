---
id: 8181
title: "IR path: the flat files of src/ir move into topic sub-directories"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: ir
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
depends_on: [8180]
related: [3518, 6797]
loc-budget-allow:
  # 2026-12-19 (#8181): the three files below moved with `git mv`; no line of code was added. The budget is keyed by
  # path, so a moved file over the limit counts as new.
  - src/ir/modules/module-bindings.ts
  - src/ir/prepared-program/prepared-component-dependencies.ts
  - src/ir/prepared-program/program-source.ts
  # 2026-12-19 (#8181): no code added. The import specifiers of moved modules are longer, so the formatter re-wraps
  # import statements over more lines (+25, +12, +6, +4, +3 lines).
  - src/ir/from-ast.ts
  - src/legacy/ir-bridge/selection/select.ts
  - src/legacy/ir-bridge/integration.ts
  - src/compiler.ts
  - src/ir/identity.ts
func-budget-allow:
  # 2026-12-19 (#8181): moved with their files, bodies unchanged.
  - src/ir/prepared-program/prepared-component-dependencies.ts::collectFunctionEvidence
  - src/ir/objects/source-plain-objects.ts::programObjects
---

# #8181 — topic sub-directories for the flat files of `src/ir`

Child 4 of [#8177](./8177-ir-path-modularization.md). Builds on [#8180](./8180-side-backends-to-src-experimental.md).

## Problem

Measured 2026-12-19 on the #8180 branch (e02e5d48): `src/ir` holds 266 `.ts` files side by side, 84.7k lines. A reader
cannot see from the listing which files belong together: the seven `module-binding-*` files, the class files, the
Prepared whole-program producer and consumer, and the DOM capability all sit in one list with the entry points
(`from-ast.ts`, `builder.ts`, `nodes.ts`). Project-lead decision of 2026-12-19: group them into sub-directories.

## Implementation Plan

Pure `git mv` plus the rewrite of import specifiers. No declaration moves between files and no file is renamed.

- **Mapping.** 202 files go into 17 new directories, by the topic their name and header comment state:

  | directory           | files | what it holds                                                                    |
  | ------------------- | ----- | -------------------------------------------------------------------------------- |
  | `modules/`          | 18    | module bindings and their homes, module-init, imports and export resolution      |
  | `functions/`        | 21    | function values, closures, `arguments`, parameters, `this`, Annex B functions    |
  | `classes/`          | 12    | class values, members, derived constructors, function-constructor classes        |
  | `objects/`          | 17    | object literals, the open-object carrier, `Object` statics, descriptors, wrappers |
  | `arrays/`           | 10    | array elements and literals, dense-array plans, native ArrayBuffer / DataView    |
  | `strings/`          | 7     | string builders, the `String.prototype` surface, char loops                      |
  | `regexp/`           | 4     | RegExp admission, match uses and the runtime contract                            |
  | `async/`            | 13    | async functions, generators, the suspending state graph, promise delay, timers   |
  | `dynamic/`          | 14    | the dynamic value: homes, patterns, iteration, member keys, source contracts     |
  | `eval/`             | 6     | `eval` and other dynamic code with a literal text, the runtime-eval boundary     |
  | `dom/`              | 7     | the standalone DOM capability                                                    |
  | `host/`             | 4     | host Date and extern surfaces, the host-free runtime intents, console            |
  | `realm/`            | 13    | built-in globals and their members, script `var` properties, thrown errors       |
  | `bindings/`         | 9     | binding and destructuring patterns, assignments, identifier reads                |
  | `control-flow/`     | 7     | switch, short-circuit selection, loop proofs, abort bodies                       |
  | `numeric/`          | 8     | i32 / f64 arithmetic proofs, the boolean brand, numeric slots                    |
  | `prepared-program/` | 32    | producer, schema, codec and consumer of the Prepared whole-program path          |

  The full list is `git diff --stat -M` of this PR; the map file is reproduced in the PR body.

- **What stays at the top (25 files and the barrel).** Files that belong to no single topic: the entry points
  `from-ast.ts`, `builder.ts` and `lower-generic.ts` (all three are split by step 5); the IR's own vocabulary and
  identity (`nodes.ts`, `types.ts`, `identity.ts`, `outcomes.ts`, `planning-identity.ts`, `planning-sites.ts`,
  `abi-bindings.ts`, `ast-lowering-plans.ts`, `contract.ts`, `describe-ir-type.ts`, `intrinsics.ts`); whole-function
  passes and proofs (`propagate.ts`, `verify-alloc.ts`, `instruction-digest.ts`, `frozen-body-batch.ts`,
  `self-hosted-ir.ts`); what the selector and other layers ask (`capability.ts`, `selection-options.ts`,
  `selection-admissions.ts`, `js-tag.ts`, `standalone-route-manifest.ts`, `semantic-declaration-snapshot.ts`); and
  `index.ts`.
- **Two kinds of directory.** The existing ones name a phase (`analysis/`, `passes/`, `lowering/`, `backend/`) or a
  layer (`core/`, `runtime/`, `program/`). The new ones name a language topic and hold what the front end needs for it:
  recognisers, plans and the lowering helpers `from-ast.ts` calls. `async/` holds generators and the timer shims too,
  because they share the suspending state graph. `prepared-program/` holds the flat `program-*` files that cannot enter
  the layer root `program/` yet (next point).
- **Why new directories and not the existing ones.** `core/`, `runtime/`, `program/` and parts of `analysis/` and
  `passes/` are roots of active layers in `scripts/compiler-boundaries.json`: a file placed there must already satisfy
  that layer's allowed edges, and these files do not yet (their rows say `mixed-needs-split`). The new directories are
  not layer roots, so each moved row keeps its state, layer and destination and changes only its `path`. The flat
  `program-*` files therefore go to `prepared-program/`, beside `program/`, not into it.
- **Tooling.** `mv_modules.py` (same tool as #8178/#8179) for the moves and specifiers; a second pass for path mentions
  with a file extension in comments, the `path` of each moved row in `scripts/compiler-boundaries.json` and
  `plan/log/ir-optimization-retirement-ledger.md`; a third, by hand, for tests and scripts that name a moved file in a
  string or a regular expression (child-process scripts, load guards, deny lists).

Acceptance criteria:

1. Compiler output is byte-identical on both pipelines (Prepared: 805 programs; ordinary: 813 lines) to main.
2. Every touched test file gives the same verdict per case as on the parent branch.
3. All source gates pass; the only grants are the path-keyed size budgets of moved files.
4. Code quality: no file content changes other than import specifiers, path mentions and formatter re-wraps.

## Not in this slice

- The 38 pure re-export files at the top of `src/ir` (`program-input.ts`, `runtime-manifest.ts`, `lower.ts`, …) stay.
  Measured with a dry run on 2026-12-19: dissolving them rewrites 757 import declarations in 419 files, and 24 test
  files (`tests/issue-3518-*-seam.test.ts` and others) import them as namespaces to assert that the old path still
  forwards the owner's objects. Removing them is a decision about those tests, so it is its own issue.
- Moves into the layer roots (`core/`, `program/`, `runtime/`): each needs the file's edges cleaned first (#3518).
- Renaming files whose prefix now repeats the directory (`modules/module-bindings.ts`).
