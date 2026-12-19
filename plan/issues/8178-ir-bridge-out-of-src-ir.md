---
id: 8178
title: "IR path: code only the legacy pipeline runs leaves src/ir for src/legacy/ir-bridge (move, slice a)"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: ir, codegen, ci
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
depends_on: [8176]
related: [3113, 4601, 7942]
loc-budget-allow:
  - src/legacy/ir-bridge/integration.ts
  # 2026-12-19 (#8178): the file is src/ir/integration.ts moved, not new code (the gate compares paths without
  # rename detection). 10,931 lines before, 10,941 after: ten lines are import statements the formatter re-wrapped
  # because the relative paths got longer.
  - src/codegen/ir-prepared-free-functions.ts
  # 2026-12-19 (#8178): +4 lines, one import statement the formatter wraps because the path to the bridge is longer.
func-budget-allow:
  # 2026-12-19 (#8178): the six functions below moved with src/ir/integration.ts, bodies unchanged.
  - src/legacy/ir-bridge/integration.ts::compileIrPathFunctions
  - src/legacy/ir-bridge/integration.ts::preregisterDynamicSupport
  - src/legacy/ir-bridge/integration.ts::makeDynamicLowering
  - src/legacy/ir-bridge/integration.ts::makeFromAstResolver
  - src/legacy/ir-bridge/integration.ts::makeResolver
  - src/legacy/ir-bridge/integration.ts::resolveAndObserveCallableProvider
import-cycles-allow:
  - codegen->legacy: 11 # 2026-12-19 (#8178): the pair codegen<->legacy is the old pair codegen<->ir under its real name; ir->codegen drops from 74 value edges to 0 in the same change
  - legacy->codegen: 78 # 2026-12-19 (#8178): the 74 ir->codegen edges of the moved files plus 4 that were same-directory imports before
---

# #8178 — code only the legacy pipeline runs leaves `src/ir`

Child 2 (slice a) of [#8177](./8177-ir-path-modularization.md). Builds on
[#8176](./8176-prepared-closure-without-legacy-codegen.md).

## Problem

`src/ir` holds two things in one flat directory: the IR itself, which the Prepared whole-program path compiles with,
and code that only the ordinary pipeline runs: the glue that feeds IR-lowered function bodies into the legacy
compiler's `CodegenContext` (`compileIrPathFunctions` and its resolvers, registries and providers) and the analyses
only that glue calls (the `fnctor-*` field-fact passes, vector and string carrier layouts). A reader of `src/ir`
cannot tell which file is which, and every import from `src/ir` into `src/codegen` comes from this code.

Measured on the #8176 branch (fa70fd8c, 2026-12-19, value-import graph from the two Prepared entry modules):
120 files / 46k lines under `src/ir` lie outside the Prepared closure. 16 of them only tests reach (child 3). Of the
other 104:

- 39 files / 20.1k lines meet the rule of this slice (below). **This slice.**
- About 34 are contract and type modules that Prepared code imports as types (`program/prepared-contracts.ts`,
  `runtime/contracts/prepared.ts`, `core/value-references.ts`, …). They stay.
- The Linear glue (`backend/linear-integration.ts` and what only it reaches) stays for a later slice: it feeds
  `src/codegen-linear`, a backend that is kept.
- Six `dom-*.ts` files stay: the DOM-on-Prepared work (#8053) wires them into the Prepared path next.
- `select.ts` (13.4k lines only the ordinary pipeline uses) and five smaller files are mixed: Prepared code calls
  a handful of their declarations. They need an extraction first. **Slice b, own issue.**

## Implementation Plan

Pure move, no code change.

- **Rule for a file to move:** it lies directly in `src/ir`; no module of the Prepared closure imports it, not even
  for a type; nothing that stays in `src/ir` or elsewhere outside `src/codegen` imports it; and it is reached from
  `integration.ts` or imported only by `src/codegen`. The rule is "only the legacy pipeline runs it", not "it
  touches `CodegenContext`": 26 of the 39 files import nothing from `src/codegen` (the `fnctor-*` analyses,
  `vec-layout.ts`, `string-carrier.ts`, `async-prepare.ts`, `integration-report.ts`). They move with their only
  caller. Sorting the directory into glue and analysis is not part of a move.
- **Destination: `src/legacy/ir-bridge/`**, flat, same file names. `scripts/compiler-boundaries.json` already plans
  this root as the unit `legacy-ir-bridge`; the 39 rows get the new path and that unit as `destination` (it was
  `ir-core`). Not `src/codegen/ir-bridge/`: a trial move there made the gates that scan only `src/codegen` (coercion
  sites, checker usage, dead exports) count 20k lines they had never seen as growth.
- `git mv` the files; repoint every relative specifier in `src/`, `tests/`, `scripts/` and `benchmarks/` (static,
  dynamic and inline `import("…")` types, `new URL(…)`, path strings, and the paths named in source comments). No
  re-export is left at an old path. History notes that name the old path keep it.
- `src/ir/index.ts` drops `export * from "./integration.js"`, so `src/ir` has no edge into the bridge. The seven
  tests that took bridge names through that barrel import them from `src/legacy/ir-bridge/integration.js`.
- Left in `src/ir` although only the ordinary pipeline runs them, because something that stays imports them:
  `prepared-component-dependencies.ts` (`program.ts` imports a type) with its two helpers
  `capability-abi-validation.ts` and `prepared-instruction-support.ts`; `semantic-declaration-snapshot.ts`
  (`src/checker` imports it); `standalone-route-manifest.ts` (`src/compiler` imports a type); `js-tag.ts` (a
  re-export shim that `backend/handles.ts` reads).
- Gates:
  - `check-prepared-closure` also forbids `src/legacy/`, with a test row.
  - `check-ir-layering` counts imports of `src/legacy/` like imports of `src/codegen/`, with a test row, so the
    bridge cannot be imported back into `src/ir`, type-only included. Its baseline goes from 89 import lines in 10
    files to **0**, banked with the gate's `--update` (`tests/issue-3113-ir-layering-gate.test.ts` requires
    baseline == live). It stays a ratchet: at 0 any new edge fails until a reviewed `--update`.
  - `scripts/jstag-seam-baseline.json` and `scripts/ir-kind-neutrality-baseline.json` key `integration.ts` by
    path: re-keyed with the gates' own `--update` / `--update-on-decrease`, as their failure text asks. The JsTag
    count of the file was stale (38 recorded, 30 real).
  - Budget and import-cycle gates compare paths, so the moved god file, its six long functions and the renamed
    directory pair need the grants in this file's frontmatter. None of them is growth.
- Tests that reach a moved file without importing it are repointed too: two sandboxes that copy `src/ir`
  (`issue-3518-core-kind-neutrality`, `issue-5298-…`), one path join (`issue-3526-string-boundary-schema`), and
  five lists of modules that typed preparation must not load (they named `src/ir/async-prepare`; they now forbid
  `src/legacy/`).
- 50 cases in 14 touched test files already failed on main 400258b4. The pre-push hook runs a touched test file
  whole, so they are marked `it.fails` and listed under [#8117](./8117-root-tests-already-failing-before-gc-removal.md),
  the existing list for such cases.

### Acceptance criteria

- No file content changes except import specifiers, path strings and formatter re-wraps of import statements.
- Ordinary pipeline: byte-identical output for the 805 proving programs compiled without the Prepared front door
  and the four benchmark suites (standalone and linear), main vs head.
- Prepared path: `scripts/prepared-byte-identity.mts` identical, main vs head.
- `src/ir` has no import of `src/codegen` and none of `src/legacy`, and a gate holds that.
- No test case that passes on main fails on head, in the test files that import or read a moved file.
- Code quality: no shim, no re-export, no duplicate left behind; the directory holds exactly what the rule says.

## Result

Head of this PR, with main 6608216b merged in, against main 6608216b; both measured 2026-12-19 on the same box (Node 22). The test rows were measured against main 400258b4, before that merge:

| check | result |
|---|---|
| moved files, old vs new content with specifiers and paths normalised | 39 of 39 identical; two files have import statements the formatter re-wrapped |
| ordinary pipeline, 805 proving programs without the Prepared front door + 4 benchmark suites × 2 targets | 813 of 813 lines identical (778 binaries, 7 refusals, 28 exceptions, same on both sides) |
| Prepared path, `scripts/prepared-byte-identity.mts` | 805 of 805 identical (748 binaries, 29 refusals, 28 exceptions) |
| `src/ir` imports of `src/codegen` or `src/legacy` (`check-ir-layering`) | 0 (was 89 lines in 10 files) |
| value edges `ir -> codegen` (`check-import-cycles`) | 0 (was 74); the pair codegen/ir is no longer two-way |
| 70 touched root test files | green; the 50 cases marked `it.fails` are exactly the cases that fail on main |
| 198 further test files that import a file outside the Prepared closure | no case passes on main and fails on head |
| typecheck, lint, format, budget and ratchet gates, boundary inventory | pass |

`tests/issue-3518-typed-program-source-free.test.ts` (not touched) fails the same four cases on main and on head.

Follow-up, slice b of #8177 child 2: extract what Prepared code uses out of `select.ts`,
`select-planned-closure-operands.ts`, `fnctor-field-writes.ts`, `select-expression-structure.ts`,
`array-methods/selection.ts` and `empty-object-literal.ts`, then move them; then the files this slice left behind
for an import that goes away with it.

## Review

Fresh-context adversarial review of the first cut (2026-12-19). It confirmed: no behaviour change in any moved
file or importer, baselines re-keyed only, grants exact, `it.fails` markings equal to the failures on main.
Findings and what was done:

| # | finding | outcome |
|---|---|---|
| 1 | `issue-3518-core-kind-neutrality` copies only `src/ir` into its sandbox: 14 cases broke | fixed, sandbox copies the bridge too (also in `issue-5298-…`) |
| 2 | `issue-3526-string-boundary-schema` joins the old path: 1 case broke | fixed |
| 3 | three more must-not-load lists named `src/ir/async-prepare` | fixed, all five lists forbid `src/legacy/` |
| 4 | no gate for "`src/ir` does not import the bridge" | fixed in `check-ir-layering` (counts `src/legacy/`), test row added. Kept as a ratchet at 0 instead of a hard rule: a raise needs a reviewed `--update` either way |
| 5 | destination contradicted the planned unit `legacy-ir-bridge` in the boundary manifest | fixed: moved to `src/legacy/ir-bridge/`, rows point at that unit |
| 6 | "one concern per directory" was not true: 26 files do not touch `CodegenContext` | claim dropped, the move rule is stated as it is |
| 7 | `prepared-lowering-patch.ts`, `body-accounting-note.ts`, `r2-withdrawal.ts` met the rule but stayed | moved (39 files) |
| 8 | issue had no result | this section and the one above |
| 9 | `docs/architecture/codegen-axes.md` still described 74 edges | updated |
| 10 | short-form paths in ~20 source comments | repointed |
| 11 | two history notes were rewritten to a path that did not exist then | restored |
| 12, 13, 15 | row list duplicated in `issue-4486`, a dead regex alternative, gate texts | fixed |
| 14 | `issue-4521-legacy-caller-policy` scans only `src/ir` for the mode comparison | left: the bridge has no such comparison and the test's subject is `src/ir` |
