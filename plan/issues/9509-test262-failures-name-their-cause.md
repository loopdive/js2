---
id: 9509
title: "Failing test262 rows of the IR path say why they fail"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: bug
area: tooling
goal: ir-full-coverage
sprint: current
related: [2870, 2862, 7453, 7486, 7568, 9346]
---

# Failing test262 rows of the IR path say why they fail

## Problem

The website's report put 1,644 of 2,966 failures into "threw a non-stringifiable Wasm-GC exception payload"
(run 51829217388, commit 9d02020dff). Four separate faults:

1. **Exceptions.** The IR path answers what it threw through `__exn_render_kind` (#9346). The reader of the test262
   lanes, `readThrownValue`, only asked for `__exn_render_prepare`, which a module of the direct path has.
2. **Traps.** A module says at which place of the program it stopped (#7486), but the worker never read it. The row
   said `unreachable [in __js_value_unsupported_at()`.
3. **Editions.** The report counted its failures by the committed edition map, which is from 2026-10-10 and lists 2,100
   Intl tests as ES2026. So failures outside the editions showed up as "tests counted in the score above".
4. **Causes.** The report sorted by a list of patterns for the direct path's failures. #2870 and #2862, which the
   bucket named, describe that path and are closed.

A fifth showed up on the way: since Intl is on main (#8873, landed 2026-12-25), the runner refuses each program that names
both Temporal and Intl ("can have no other library"), which 1,597 files do.

## Implementation Plan

- `scripts/lib/wasm-exn-render.mjs`: `tryNativeExnRender` also asks the IR path's slots; `readThrownValue` takes the
  abort sites. `src/shared/contracts/native-output.ts`: an error without a name is called by its constructor.
- `scripts/test262-realm-library.mjs`: a compiled library carries its text, as the executable's does (#9338), so a program
  that needs a second library takes both as text.
- `scripts/lib/test262-ir-root-causes.ts`: the cause of a row, read from its error through the existing `nonPassReason`.
- `scripts/build-test262-report.mjs` loses 750 lines: the map moves to `lib/test262-root-cause-map.mjs`, the curated
  buckets of the direct path to `lib/test262-legacy-root-causes.mjs`. The job log lists the causes.
- `test262-sharded.yml`: the edition step runs before the report, which reads the run's own map.
- `report.html`: 25 causes and a button for the rest; the heuristic for reports without a breakdown goes.

Acceptance: no row of the sample carries the label of #2870, and no verdict changes.
