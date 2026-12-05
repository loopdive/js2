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

- `src/ir/source-closure-invocation.ts`: `prepareSourceClosureInvocations(checker, sources, identity, diagnostic)`,
  the positional shape of the sibling `prepare*` steps. A confirmed site (a `.call`/`.apply` of a source closure
  literal) becomes the owner before `candidate` can refuse it (spread, optional call, non-literal `apply` list). The
  whole-source effect proof has no site of its own and refuses on behalf of the first certified site. The caller's
  cursor is restored afterwards, so the next step (`prepareSourceDirectCalls`) keeps its own fallback owner.
- One owner type: `IrPlanningDiagnosticOwner` in `planning-identity.ts` replaces the private `SourceDiagnosticOwner`
  of `program-source.ts` and the inline copy in `program-source-direct-calls.ts`.
- `src/ir/program-source.ts`: one call-site change; the driver shrinks.
- Tests call the planner through one fixture, `closureInvocationPlans` (`tests/helpers/typed-program-fixtures.ts`),
  which builds the identity the driver supplies.
- No new predicate or module; no change on the success path, so bytes are identical.

Based on #7867 (its consumer replay pin; this PR changes that file's planner calls). Carries the
native-getter-invocation P1 pin "(pinned until #7804)" from #7813, since this PR must change that file too.

Acceptance: every closure-invocation refusal is `unsupported` at the call site's unit, `run`'s here (new test, five
rows, red on main); the six getter-invocation rows pass; prepared-bytes and the gc byte-diff sample are identical.

## Review

Fresh-context review of 4399851b: CHANGES REQUESTED. Findings 1 (three site refusals before the owner was set), 3
(owner carried into the next step), 4 (optional bag), 5 (duplicate type), 6 (narrating comment) and 7 (weak
assertion, missing rows) are fixed as above. Finding 2 (the first site is a convention, not the culprit) is kept: the
proof is whole-source and has no culprit site; the first certified site is deterministic and documented.
