---
id: 7913
title: "issue-4577-dom-interaction-bridge is red on main: its Calendar-lane row hard-codes 38/38, which two deliberate changes moved"
status: done
completed: 2026-12-07
assignee: ttraenkler/T-main-red2
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: tests
goal: ir-full-coverage
sprint: current
related: [4577, 3523, 6979, 7103]
---

# Issue #7913 — The DOM-bridge test's Calendar-lane row must follow the IR-only baseline

## Problem

On main `2f3b1b62`, the row "leaves the post-timer JavaScript-host Calendar lane at 38/38…" of
`tests/issue-4577-dom-interaction-bridge.test.ts` fails. It expects 38 emitted outcomes and no other outcome in the
`check:ir-only` single-host lane. The lane has 26 emitted, 12 unsupported and 3 non-executable.

## Measurements

Bisect along main's first-parent history. Each boundary was re-checked twice; manual forced checkouts were needed
because `website/public/acorn/acorn.wasm` changes its LFS state across history. There are two stacked causes, both
deliberate:

1. `e0b46482`, #5367 (issue #3523 R4 gap 4, 2026-08-31):
   - async, builtins and classes now each record one truthful non-executable module-init row;
   - the baseline raised `nonExecutableFloor` to 3;
   - the row expected 0 non-emitted outcomes. Non-emitted went from 0 to 3; emitted stayed 38.
2. `c0532daf`, #6899 (issue #6979 S7-a, 2026-10-26):
   - it removed the `host-assisted` profile the lane was measured under;
   - the lane was re-banked at 38 → 26 emitted with 12 unsupported, a stakeholder waiver (2026-10-24/25, recorded in
     #6979 and in `scripts/ir-only-baseline.json`);
   - #7103 owns ratcheting it back to 38/0;
   - emitted is 38 at `c0532daf^1` and 26 at `c0532daf`.

Neither change touched this test, so the row has been red since 2026-08-31.

## Implementation Plan

Test-only, plus one export in a script:

- `scripts/check-ir-only.ts`: export `loadBaseline`, so the test reads the committed baseline through the same loader
  as the CLI. That loader brings the path and the schema check; neither is duplicated.
- `tests/issue-4577-dom-interaction-bridge.test.ts`: the row runs `evaluateIrOnlyReport` on the single-host lane
  against that baseline, under the `hybrid` policy, and expects no failure for that lane.
  - The baseline passed holds only the single-host lane's row, so the evaluator's global checks stay live while it
    does not require the standalone lane, which this row does not observe (review).
  - When #7103 raises the floor, the row follows without an edit.
  - Its title drops "38/38".
  - Its comment names #6979 S7-a and #7103.

**Acceptance:**

- the row passes on main;
- a lower `emittedFloor` breach or a higher `unsupportedCeiling` breach makes it fail;
- no JS-host code changes.

## Result

Local run on Node 22.23.5, main `2f3b1b62`: the file passes 7/7.

The evaluator flags a breach:

- with `emittedFloor` 27: `emitted floor regressed 26 < 27`;
- with `unsupportedCeiling` 11: `unsupported population grew 12 > 11`.
