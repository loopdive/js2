---
id: 8215
title: "Implement String.raw in the Prepared realm"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7350, 7557, 7931]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# String.raw in standalone IR

The ES2015 String.raw directory has zero passes in 30 cases on 00ab3010cc5e4.
The catalog knows the property but does not implement its algorithm.

## Implementation Plan

- Implement the operation in the IR program layer. Share variadic static
  dispatch with String.fromCharCode. Reuse ToObject, LengthOfArrayLike,
  indexed access, ToString and string assembly. Never truncate the vector
  to the three fixed operands or convert unused substitutions.
- Add the name, id and appended selector in the native catalog. Those three
  catalog entries account for the LOC allowance. Keep algorithm code out of
  the catalog and preserve existing selectors.
- Validate the descriptor, non-constructibility, getter and conversion order,
  missing versus explicit undefined and abrupt completions. Reconcile the
  existing Array.prototype.toLocaleString row missing in the baseline native
  requirements test, separately reproduced on the unchanged parent.

## Validation

26 of 30 pass with verified IR. The four tagged template expressions need
separate expression lowering. All 28 fromCharCode and fromCodePoint controls
retain their verdicts. The three focused suites pass 43 tests.

On 2026-12-21 against 5c4eaaf2ff97 the repaired catalog retains all 522
prior selectors and adds String.raw at the end. Reserve the ToObject wrappers
for primitive inputs. All 45 focused unit tests pass. String.raw remains
26/30 on its own and passes 30/30 together with #8217 in a local build.
