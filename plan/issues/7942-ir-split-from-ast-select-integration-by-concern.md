---
id: 7942
title: "IR: split from-ast.ts, select.ts and integration.ts (42k LOC in three files) by concern, and give src/codegen subfolders"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: refactor
area: compiler
language_feature: compiler-internals
goal: maintainability
parent: 7936
related: [3108, 3111, 3282, 6797, 6808]
---

# #7942 — the IR is growing into the god files it is meant to replace

## Measurements (main `a9df2da8`, `scripts/loc-budget-baseline.json` and `scripts/func-budget-baseline.json`, 2026-12-08)

| File | LOC | top-level functions |
|---|---|---|
| `src/ir/from-ast.ts` | 16,775 | 360 |
| `src/ir/select.ts` | 14,580 | 397 |
| `src/ir/integration.ts` | 10,953 | — |
| `src/ir/lower-generic.ts` | 4,352 | — |

Largest IR functions: `lowerIrFunctionBody` (src/ir/lower.ts) 2,779 lines,
`emitInstrTree` 1,919 lines.

The CLAUDE.md rule for `src/ir/` (2026-10-22) asks for one concern per module
and no long files or functions. These three files are now the three largest in
`src/`, larger than any legacy codegen file. The call-shape god functions in
legacy codegen are already tracked (#3111, #3282, #3108), the import cycle by
#6797/#6808. Nothing tracks the IR's own size. The import-cycle SCC grew from
693 files (#6797) to 698 (`scripts/import-cycles-baseline.json`).

Separately, `src/codegen/` holds 822 `.ts` files in one flat directory
(`scripts/flat-dir-budget-baseline.json`), and `src/` itself has 51 loose
top-level modules (preludes, shims, providers). Navigation relies on grep.

## Implementation Plan

1. **Map before moving.** For each of the three IR files, list the concerns it
   holds (for `from-ast.ts`, e.g. statements, expressions, patterns, classes,
   functions/closures, Prepared-path admission; for `select.ts`, one module per
   refusal family). Record the map in this issue with the line ranges.
2. **Split mechanically, one concern per PR**, into `src/ir/from-ast/`,
   `src/ir/select/`, `src/ir/integration/`, keeping a thin index that
   re-exports. No behaviour change: WAT byte-identical on the equivalence
   corpus.
3. **Split `lowerIrFunctionBody` and `emitInstrTree`** into a dispatch table
   per instruction family next to their siblings.
4. **Lower the ratchets after each split** (`loc-budget`, `func-budget`) so the
   files cannot grow back; add `src/ir` to `flat-dir-budget`.
5. **`src/codegen/` subfolders** by concern (calls, objects, arrays, strings,
   async, generators, numbers, runtime helpers), moving files without edits;
   lower the flat-dir budget each step. Coordinate with the lanes first
   (`scripts/pr-file-overlap.mjs`): moves conflict with every open PR touching
   those files, so do them in small batches right after a merge wave.
6. **Gather `src/` root modules** into `src/preludes/`, `src/providers/`,
   `src/cli/`.

## Acceptance criteria

- No file under `src/ir/` above 3,000 lines; no IR function above 300 lines
  without a recorded `func-budget-allow:` grant.
- `src/codegen/` flat count below 150.
- Equivalence gate and test262 current edition unchanged; JS-host output
  byte-identical.
- Code-quality acceptance per the IR rule: an adversarial review finds no
  duplicate helper created by the split.
