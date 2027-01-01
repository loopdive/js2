---
id: 10339
title: "Track compiler correctness and CI follow-ups from the December 28 review"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: planning
area: planning
goal: ci-hardening
assignee: "ttraenkler/codex"
---

# Track compiler correctness and CI follow-ups from the December 28 review

## Implementation Plan

Track the independently testable changes from the review of [d06378f37a](https://github.com/loopdive/js2/commit/d06378f37ab628e492a68f40e056a5d396608e2f).
Each implementation records its own baseline, controls and observed results. Keep this index separate from changes to the compiler and the workflows.

## Work

- [10335 · Gate every Test262 edition in the merge queue](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10335-test262-all-editions)
- [10336 · Preserve RegExp cursors, typed array views and own keys across Wasm exports](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10336-bridge-state)
- [10337 · Terminate recursive promise analysis for async exports](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10337-promise-analysis)
- [10338 · Reject incomplete differential reports before comparison or baseline refresh](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10338-diff-report-coverage)
- [10340 · Keep public compiler and export checks in the required issue-test selection](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10340-pin-public-regressions)
- [10342 · Match generated TypeScript declarations to callable JavaScript exports](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10342-export-declarations)
- [10343 · Fail the library build on declaration errors and clear the TypeScript 5 diagnostics](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10343-strict-declaration-build)
- [10344 · Make npm comparison failures and unexecuted tests observable](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10344-npm-evidence)
- [8620 · A spread argument counted at run time in a call of a module's function on the Prepared path](8620-run-time-counted-spread-in-module-graphs.md). The focused Zod 4.6.7 replay located the failure at `checks.minLength(...args)`. The module fix gave `0, 1, 1` for `"x", "ok", "good"` in both raw and optimized Wasm. The full npm report still describes the previous measurement.
- [10345 · Bound direct IR imports of WasmGC and reduce cycles in the program layer](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10345-ir-backend-boundaries)
- [10346 · Measure and reduce the JavaScript needed to start the playground](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10346-playground-startup)
- [10348 · Fail closed when the local quality runner cannot start its checks](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10348-quality-runner-errors)
- [10349 · Preserve Boolean results in JavaScript wrappers of scalar Wasm exports](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10349-boolean-export-signatures)

## Cross-branch verification

On a temporary tree combining the 13 review branches at `ea111ca3a831`, both TypeScript checks passed. The original consumer compiled against identical declarations from the two targets. All 34 comparisons with Node agreed, including the async, buffer, regular expression and property cases. The original `issue-8932-value-bridge` suite passed all 15 tests. The seven mandatory files passed 61 tests with one existing skip. This check preceded the separate module spread fix.

Both differential gates accepted the complete 120-file control. Each returned 1 for a mismatch and 2 for a missing row or an empty report. The Test262 artifact replay compared 42,862 numbered paths and caught the injected ES2027 regression. The first merge-group run will provide the fresh per-file measurement.

## Checks on the updated base

- [9442 · Run --target wasi programs as components of WASI 0.3, and measure them](9442-wasi-0-3-component.md). The component test waited relative to process creation on the reviewed commit. The input driver in [the merged WASI change](https://github.com/loopdive/js2/pull/10103) now waits for the guest output. Both the component step and the [whole smoke job](https://github.com/loopdive/js2/actions/runs/52262320400/job/161618993044) passed on ea111ca3. No second timing patch is needed.
- [10309 · Resolve node:fs/promises in the Pages browser build](10309-node-compatibility-pages.md). The [Pages build](https://github.com/loopdive/js2/actions/runs/52258426493/job/161606094746) already resolves `node:fs/promises` correctly and opened the playground in Chrome. The remaining performance work is tracked separately.
- The package declares Node 20 as its minimum. The README now links to the required Wasm features for compiling and running the getting-started examples. An engine that rejects opcode `0x1f` cannot validate those modules.
- The 1,029 object probes matched Node on both backends. Of 11,638 numerical comparisons per backend, three negative powers differed in the last place. These are comparison controls, not evidence of an ECMAScript violation. Retain the inputs if exact numerical matching becomes a separate goal.
