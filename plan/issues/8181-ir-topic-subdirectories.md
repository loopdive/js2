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

## Result

Measured 2026-12-19 on this branch with main `56ac691f` merged in.

- 202 files moved; the top of `src/ir` holds 64 `.ts` files (before: 266): 25 modules, the barrel and 38 re-export
  files. No declaration changed: outside import specifiers and path mentions the diff of `src/` is formatter re-wraps.
- Compiler output: Prepared path 805 of 805 programs and ordinary pipeline 813 of 813 lines byte-identical to main
  (`scripts/prepared-byte-identity.mts`, and the same programs plus the benchmark suites without the Prepared door).
- Tests: the 267 touched test files and 46 untouched ones that use an `src/ir` path outside an import (10,249 cases)
  give the same verdict per case as on the parent. The first comparison found six cases that had turned red, all in
  tests that read source text or build probe files next to moved modules; they are fixed (below).
- Merge-queue selection: the 76 changed root test files the queue runs all pass on Node 25. 34 cases in 12 of them were
  already red on main; they are marked `it.fails` with a `(#8117)` note and listed in
  [#8117](./8117-root-tests-already-failing-before-gc-removal.md).
- Gates: typecheck, lint, format, loc/func budget, import cycles, layering, coercion sites, flat-dir budget, oracle
  ratchet, dead exports, Prepared closure, experimental isolation, js-tag seam, kind neutrality, dialect, pushraw, IR
  fallbacks, CLAUDE.md paths, issue integrity, orphaned scripts, tracked-ignored, IR adoption, stack balance, codegen
  fallbacks, any-box sites, speculative rollback, standalone arms, done-status integrity, compiler-boundaries inventory.
- Not run: full test262 and the full vitest suite (merge queue).

## Review

Fresh-context adversarial review on 2026-12-19 (the move commit plus this plan). It confirmed the moves, the 2,463
rewritten specifiers and the inventory rows, and found that the path-mention pass had gone too far in some places and
not far enough in others.

Fixed:

1. Two fixture tests (`issue-3518-startup-boundary`, `issue-3518-program-abi-seam-boundary`) had synthetic policy
   paths rewritten, among them the layer root `src/ir/program`: restored; only their reads of the real policy follow
   the new paths.
2. `scripts/ir-whole-program-replay.mjs` and seven tests and helpers deny or require modules by regular expression
   over a flat `src/ir/<name>` path; after the move they matched nothing. All follow the new directories.
3. Child-process scripts and URL assertions in six tests named moved files as strings: updated.
4. A hash-pinned fixture (`scripts/lib/fixtures/frame-delay-original-instruments/…receipts.mjs.txt`) had been
   rewritten: restored.
5. A thrown message in `capability.ts` had changed with its path: the file is back at the top, the message unchanged.
6. Seven placements: `capability.ts`, `standalone-route-manifest.ts`, `semantic-declaration-snapshot.ts` and the
   facade `intrinsics.ts` stay at the top; `capability-abi-validation.ts` goes to `prepared-program/`,
   `ambient-global-function-call.ts` to `realm/`, `definitely-boolean-expression.ts` to `numeric/`.
7. Plan counts and the description of what stays at the top; the rule for phase versus topic directories is stated.
8. A history record in `scripts/compiler-boundaries.json` (`moves[].from`) had been rewritten: restored.

Found by the test comparison after the review: four tests assert the text of an import specifier or write a probe file
beside a moved module (`issue-3518-typed-async-preparation`, `-core-vocabulary-seam`, `-program-abi-seam`,
`-startup-boundary`); their expectations follow the new depth.

Rebutted:

- "`async/` should be `suspension/`": kept; most of its files are named `async-*` or `promise-*`, and the plan says why
  generators live there.

Verdict after the fixes: quality goal met.

## Not in this slice

- The 38 pure re-export files at the top of `src/ir` (`program-input.ts`, `runtime-manifest.ts`, `lower.ts`, …) stay.
  Measured with a dry run on 2026-12-19: dissolving them rewrites 757 import declarations in 419 files, and 24 test
  files (`tests/issue-3518-*-seam.test.ts` and others) import them as namespaces to assert that the old path still
  forwards the owner's objects. Removing them is a decision about those tests, so it is its own issue.
- Moves into the layer roots (`core/`, `program/`, `runtime/`): each needs the file's edges cleaned first (#3518).
- Renaming files whose prefix now repeats the directory (`modules/module-bindings.ts`).
