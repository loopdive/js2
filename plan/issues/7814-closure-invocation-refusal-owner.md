---
id: 7814
title: "Closure-invocation effect refusal escapes as an invariant error in an entry without module-init code"
status: done
created: 2026-12-05
updated: 2026-12-05
completed: 2026-12-05
priority: high
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 3518
related: [7372, 7813]
---

# An owner-less closure-invocation refusal

## Problem

Since #7499 (bd02bdc8, Annex B block functions), a Prepared program whose closure-invocation effect proof refuses
(`native closure invocation: syntax DeclareKeyword has no closed primordial-effect proof`, …) can fail with
`PreparedIrProgramInvariantError: source preparation failed without an original owner` instead of a located
`unsupported` result. Six rows of `tests/issue-3518-native-getter-invocation.test.ts` ("rejects … instead of granting
a getter syntax exemption") have been red on main since then.

Cause: `prepareIrProgramSources` runs `prepareSourceClosureInvocations` with the diagnostic owner set to
`moduleInitUnitIdBySourceFile.get(sourceFiles[0])`, which #7499 added for `scriptBlockFunctionHomes`. A module entry
whose top level only declares (`export function run() {…}`) has no module-init unit, so the owner is `undefined` and
the catch turns the refusal into the invariant. Before #7499 the owner was a leftover from an earlier step.

## Implementation Plan

- `src/ir/source-closure-invocation.ts`: `prepareSourceClosureInvocations` takes an optional `owner` (the planning
  identity and the diagnostic owner, as the sibling `prepare*` steps take `diagnostic`). Before the whole-source proof
  runs, the first certified site's unit (`requireIrPlanningOwnerUnitId`) becomes the owner: the proof covers the
  whole program but refuses on behalf of its sites. Direct planner callers (tests) pass none.
- `src/ir/program-source.ts`: one call-site change, `{ identity, diagnostic }`; no growth of the driver.
- No new predicate or module; no change on the success path, so bytes are identical.

Acceptance: the refusal is `unsupported` at the site's unit (new test, red on main); the six getter-invocation rows
pass; prepared-bytes and the gc byte-diff sample are identical.
