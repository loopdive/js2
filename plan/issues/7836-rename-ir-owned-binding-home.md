---
id: 7836
title: "Rename irOwnedScriptVarHome for its var + let/const scope"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: low
horizon: s
sprint: current
goal: ir-full-coverage
task_type: refactor
area: ir
parent: 7831
related: [7831, 7685, 7829]
---

# Rename `irOwnedScriptVarHome` for its `var` + `let`/`const` scope

Follow-up from the adversarial review of #7831 slice 1 (PR #7892, finding 3). Since #7831,
`irOwnedScriptVarHome` (`src/ir/module-binding-script-var-home.ts`) classifies the IR-owned home of a top-level
`let`/`const` as well as a `var`: it supplies both the resolver's `scriptVarHome` and `lexicalHome` options. The name
says `var` only. The rename was left out of #7892 because #7890 edited the same callers while #7892 was open.

## Implementation Plan

- Rename the export to `irOwnedBindingHome`, and the file to `module-binding-home.ts` if no other export of the file
  stays `var`-specific (check `entryExportsOnlyLocalBindings`, `holdsUntypedValue`). A pure rename: no behaviour
  change.
- Callers and references: `src/ir/source-dynamic-provenance.ts` (import and doc), `src/ir/module-bindings.ts`
  (`scriptVarHome` option doc), `src/ir/source-dynamic-contracts.ts` (doc), and the header comments of
  `tests/issue-7685-prepared-module-var-home.test.ts` and `tests/issue-7354-vg-script-var-home.test.ts`. Plan files
  that cite the old name keep it (history).
- Reuses nothing new; removes the stale name. Quality acceptance: no remaining `irOwnedScriptVarHome` under `src/`
  or `tests/`; the function's JSDoc names both options.
- Correctness acceptance: `npm run -s typecheck`, `check:dead-exports`, the two test files above and
  `tests/issue-7831-lexical-object-home.test.ts` pass; `scripts/prepared-byte-identity.mts` and the gc
  `byte-diff-corpus.mts --corpus sample` A/B identical.
