---
id: 7813
title: "Main-red: stale rows in the 3518 native substrate and realm-source integration test files"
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
related: [7804, 7809, 7814, 7815, 7463, 7378, 7382, 7397, 7415]
---

# Stale 3518 rows on main 7488b2fe

First-parent bisects from each file's last change name the merge that turned each group red. Test-only; no `src/` or
script change, so bytes are identical.

## Implementation Plan

Test-only. For each red row, a first-parent bisect from the file's last change names the merge that changed the
behaviour; the row is updated to that behaviour after reading the producing code, or pinned by name when the behaviour
is a known limit with its own issue. Acceptance: both files pass on this branch; no `src/` change.

## Result

Files: `tests/issue-3518-native-invocation-substrate.test.ts`, `tests/issue-3518-native-realm-source-integration.test.ts`
(rows below), `tests/issue-3518-native-getter-results.test.ts` (the #7864 wording nit) and
`tests/helpers/native-invocation-substrate.ts`.

| File, rows | First bad | Class | Change |
|---|---|---|---|
| native-invocation-substrate "detects post-completion … mutation" ×4 | #7378 (Perf4) | stale | each mutation asserts the seal-time `altered …` rejection (the layout audit now runs when a phase closes) and the substrate's early `noncanonical …` re-check where it has one |
| native-invocation-substrate call/apply ×2, census ×1 | #7415 (O2) | stale | a program that defines an accessor adds the realm's accessor setter call, method 1: arities `[0, 1, 3]`, one more owned function |
| native-realm-source-integration "joins actual captured getter" ×2 | #7382 (F1b) | stale | a source closure is a function object: `match` answers `sourceClosureOrdinal` |
| native-realm-source-integration typed-IR create-null provider | #7397 (O1) | stale, a gain | the realm serves `js.object.create-null`: the program is accepted and runs (7) |
| native-realm-source-integration fresh-process replay | #7502, #7619 | pinned until #7809 | the consumer loads the TypeScript frontend; the pin asserts the exact replay failure, as #7867 does for the consumer row |

The fresh-process replay pin needs the whole failing report on stdout: #7867's `writeAll` in
`scripts/ir-whole-program-replay.mjs` provides it (this branch is based on #7814, which is based on #7867).

Also: the #7864 wording nit (the callable pin comment and the #7463 note: an accidental fix fails at the pin).

Not here: native-getter-invocation's six "rejects … instead of granting a getter syntax exemption" rows are a real
bug, and its "reports unsupported getter result conversion" row is pinned until #7804; both are in #7814 (this
branch is based on it); builtin-request-literal-authentication awaits a decision (its
public declaration's literal set lacks the held-member filter).

#7815 was reserved for an early re-check of post-completion substrate mutations (R2) and is left unused: the
seal-time layout audit already rejects every such mutation, so R2 is not a regression and its fix is the test-only
substrate change above (lead decision, 2026-12-05).

Merge queue, 2026-12-05: with the call/apply and census rows updated, their programs reach `WebAssembly.Module`, and
under Node 25 (the CI engine) the substrate fixture's hand-written legacy `try` in `callThrow` made the module invalid
("a mix of legacy and new exception handling instructions"): the realm's closure method bodies take `try_table`
(`buildTargetTaggedTry`, the emitters' one form since #6979 S7-f). The fixture now builds its catch with
`buildTargetTaggedTry` too. Reproduced and verified with Node 25.9.0 (45/45) and Node 22 (45/45).
