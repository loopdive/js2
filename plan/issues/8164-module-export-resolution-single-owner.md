---
id: 8164
title: "IR: one export resolution — fold the call graph's export choice and the checker-alias import reads into module-export-resolution.ts"
status: ready
created: 2026-12-19
updated: 2026-12-19
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: []
---

# One export resolution for every import

Found in the #8093 second review (2026-12-19). `src/ir/module-export-resolution.ts` (`createModuleExports`,
§16.2.1.6.3 ResolveExport over the program's modules) answers a namespace import's member on the Prepared path. Three
other places still choose an export by their own rule:

- `program-callable-bindings.ts`: `finalChooseExportAlias` and the alias drafts choose a namespace or re-exported
  callee from the checker's export symbols (for a name two `export *` provide, the first);
- `resolveModuleBinding` (`program-source-units.ts`) and `program-startup-proof.ts` follow the checker alias of a
  named or default import;
- `declarationsReadAsValues` (`function-declaration-values.ts`) follows the checker alias of an identifier read.

The disagreements are wrong answers or refusals by accident: a named import of a name two `export *` provide
(`.tmp/rv2/c2.mts` `named-ambig`: Node SyntaxError, main 13; #8093 now refuses it with a veto), and a default import
of `export default <identifier>` (#8163).

## Implementation Plan

- **Module.** `src/ir/module-export-resolution.ts` stays the single owner. Add `importTarget(binding)`: the declaration
  an import binding resolves to (or its refusal reason), the one answer `resolveModuleBinding`, the startup proof and
  the value-read census ask.
- **Call graph.** `collectCallableAliasDrafts` takes an export's target from `ModuleExports.resolve` instead of the
  checker's export symbols; `finalChooseExportAlias` and its star-tie rule are deleted.
- **Refusals.** The ambiguous-named-import veto in `prepared-import-refusals.ts` folds into the resolution's refusal.
- **Reuse / removed:** removes `finalChooseExportAlias`, the checker-alias walks in the three files above and the
  `moduleExports` helper of the call graph that lists a module's export symbols.
- **Code-quality acceptance:** `getAliasedSymbol` is not asked for an import of a program module anywhere under
  `src/ir/` outside `module-export-resolution.ts`; one resolution object per program.

## Acceptance

`check:prepared-bytes` unchanged; the #8093 regression test and `tests/issue-3525-multi-prepared-callable-bindings.test.ts`
pass; no test262 pass → not-pass in `language/module-code`, `language/import`, `language/export`.
