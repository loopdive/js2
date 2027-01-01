---
id: 10983
title: "Load Node's internal/test/binding when a stdlib module exports only types"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10729, 8549]
---

# Let Node inspect all its bindings

## Implementation Plan

- On main at 9bd2938aa599 reproduce the failed inspection of
  `internal/test/binding` with Node v24.24.0. Identify the invalid
  function body and record which official test graphs need the module.
- In `scripts/node-lib/stdlib-bindings.mts`, handle TypeScript's empty
  module marker during translation. Keep runtime exports and reject
  unsupported export forms. Leave module availability checks and verdicts
  intact.
- Exercise the real type-only module and the full set of stdlib binding
  bodies without a Node checkout. With the pinned checkout verify the
  inspection result, compare the affected graphs and run unchanged Node
  tests. Distinguish files reaching compilation from passes. Check the
  generated Node library against the pinned sources.

## Result

The runner can load `internalBinding` and `primordials` again. The
translator now collects names, checks supported declarations and
removes export syntax in one pass. The 113 other stdlib bindings were
byte-identical to their translations on 9bd2938aa599. Only the empty
export in `tls-protocol/settings` disappeared.

On the same 4,724 in-scope test files at Node v24.24.0, 131 graphs lost a
required missing module and 246 lost a conditional one. That was the
only change in the missing and unverified lists. 128 of the 131 no
longer have any missing required module. Ten graph inspections threw
the same errors on both runs. These are dependency counts.

The regression failed on the original code with an unexpected export.
All 17 tests across the regression, runner gaps and startup options
passed after the change. The pinned library check, project typecheck,
targeted TypeScript check and formatting passed.

Of 12 previously refused original tests, all compiled and five passed
on WasmGC (async-wrap-destroyid, constants, uv-binding-constant, uv-errmap
and uv-errno). Six failed at run time, covering accessor properties,
the constants binding, two buffer tests and two primordials tests.
The debug-only buffer test skipped on both engines and the runner
counts that skip as a failure. Native Node passed the other 11.
The separate path control passed on both engines.

The regular runner measured seven affected files and the path control.
Five more used its same child runner and compiled library. The regexp
primordials test needed internal/util, outside that library, and is
excluded from these counts. No full-suite pass rate was measured.
