---
id: 8178
title: "IR path: the glue into the legacy compiler leaves src/ir for src/ir-bridge (move, slice a)"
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
  - src/ir-bridge/integration.ts
  # 2026-12-19 (#8178): the file is src/ir/integration.ts moved, not new code (the gate compares paths without
  # rename detection). 10,931 lines before, 10,941 after: ten lines are import statements the formatter re-wrapped
  # because the relative paths got longer.
func-budget-allow:
  # 2026-12-19 (#8178): the six functions below moved with src/ir/integration.ts, bodies unchanged.
  - src/ir-bridge/integration.ts::compileIrPathFunctions
  - src/ir-bridge/integration.ts::preregisterDynamicSupport
  - src/ir-bridge/integration.ts::makeDynamicLowering
  - src/ir-bridge/integration.ts::makeFromAstResolver
  - src/ir-bridge/integration.ts::makeResolver
  - src/ir-bridge/integration.ts::resolveAndObserveCallableProvider
import-cycles-allow:
  - codegen->ir-bridge: 11 # 2026-12-19 (#8178): the pair codegen<->ir-bridge is the old pair codegen<->ir under its real name; ir->codegen drops from 74 value edges to 0 in the same change
  - ir-bridge->codegen: 78 # 2026-12-19 (#8178): the 74 ir->codegen edges of the moved files plus 4 that were same-directory imports before
---

# #8178 — the glue into the legacy compiler leaves `src/ir`

Child 2 (slice a) of [#8177](./8177-ir-path-modularization.md). Builds on
[#8176](./8176-prepared-closure-without-legacy-codegen.md).

## Problem

`src/ir` holds two things in one flat directory: the IR itself, which the Prepared whole-program path compiles with,
and the glue that feeds IR-lowered function bodies into the legacy compiler's `CodegenContext` (the ordinary
pipeline: `compileIrPathFunctions` and the resolvers, registries and providers it builds on that context). The
Prepared path loads none of the glue, but a reader of `src/ir` cannot tell which file is which, and every import
from `src/ir` into `src/codegen` comes from the glue.

Measured on the #8176 branch (fa70fd8c, 2026-12-19, value-import graph from the two Prepared entry modules):
120 files / 46k lines under `src/ir` lie outside the Prepared closure. 16 of them only tests reach (child 3). Of the
other 104:

- 36 files / 19.9k lines are glue in the narrow sense: `integration.ts` reaches them, no module of the Prepared
  closure imports them (not even for a type) and no module that stays in `src/ir` imports them. **This slice.**
- About 34 are contract and type modules that Prepared code imports as types (`program/prepared-contracts.ts`,
  `runtime/contracts/prepared.ts`, `core/value-references.ts`, …). They stay.
- The Linear glue (`backend/linear-integration.ts` and what only it reaches) stays for a later slice: it feeds
  `src/codegen-linear`, a backend that is kept.
- Six `dom-*.ts` files stay: the DOM-on-Prepared work (#8053) wires them into the Prepared path next.
- `select.ts` (13.4k lines only the ordinary pipeline uses) and five smaller files are mixed: Prepared code calls
  a handful of their declarations. They need an extraction first. **Slice b, own issue.**

## Implementation Plan

Pure move, no code change.

- **Destination: `src/ir-bridge/`**, flat, same file names. Not `src/codegen/ir-bridge/`: a trial move there made
  the gates that scan only `src/codegen` (coercion sites, checker usage, dead exports) count 19.9k lines they had
  never seen as growth. A sibling directory keeps what those gates measure unchanged, and the directory name says
  what the code is.
- `git mv` the 36 files; repoint every relative specifier in `src/`, `tests/`, `scripts/` and `benchmarks/`
  (static, dynamic and inline `import("…")` types, `new URL(…)`, and path strings in comments). No re-export is
  left at an old path.
- `src/ir/index.ts` drops `export * from "./integration.js"`, so `src/ir` has no edge into the bridge. The seven
  tests that took bridge names through that barrel import them from `src/ir-bridge/integration.js`.
- Left in `src/ir` although only the ordinary pipeline runs them, because something that stays imports them:
  `prepared-component-dependencies.ts` (`program.ts` imports a type) with its two helpers
  `capability-abi-validation.ts` and `prepared-instruction-support.ts`; `semantic-declaration-snapshot.ts`
  (`src/checker` imports it); `standalone-route-manifest.ts` (`src/compiler` imports a type); `js-tag.ts` (a
  re-export shim that `backend/handles.ts` reads).
- Gates:
  - `check-prepared-closure` also forbids `src/ir-bridge/`, with a test row.
  - `scripts/ir-layering-baseline.json`: 89 import lines in 10 files → **0**, banked with the gate's `--update`
    (`tests/issue-3113-ir-layering-gate.test.ts` requires baseline == live).
  - `scripts/jstag-seam-baseline.json` and `scripts/ir-kind-neutrality-baseline.json` key `integration.ts` by
    path: re-keyed with the gates' own `--update` / `--update-on-decrease`, as their failure text asks. The JsTag
    count of the file was stale (38 recorded, 30 real).
  - `scripts/compiler-boundaries.json`: the 36 rows get the new path, nothing else.
  - Budget and import-cycle gates compare paths, so the moved god file, its six long functions and the renamed
    directory pair need the grants in this file's frontmatter. None of them is growth.

### Acceptance criteria

- No file content changes except import specifiers, path strings and formatter re-wraps of import statements.
- Ordinary pipeline: byte-identical output for the 805 proving programs compiled without the Prepared front door
  and the four benchmark suites (standalone and linear), main vs head.
- Prepared path: `scripts/prepared-byte-identity.mts` identical, main vs head.
- `src/ir` has no import of `src/codegen` and none of `src/ir-bridge`.
- Code quality: one concern per directory after the move; no shim, no re-export, no duplicate left behind.

## Result

Filled in with the measurements of the final head, see the PR.
