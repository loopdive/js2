---
id: 7463
title: "Realm-backed callable row for the native getter resource-join fixture"
status: ready
sprint: Backlog
created: 2026-11-26
updated: 2026-11-26
priority: low
horizon: s
feasibility: medium
reasoning_effort: high
task_type: test
area: ir, backend
goal: ir-full-coverage
depends_on: [7354]
related: [7354, 3518]
origin: "2026-11-26 #7415 merge: the callable row of tests/issue-3518-native-getter-resource-join.test.ts became an expected-limit pin"
---

# #7463: the getter resource-join fixture's callable row needs the realm's native call bindings

## Problem

`tests/issue-3518-native-getter-resource-join.test.ts` runs four getter programs (number, boolean, false, callable)
through a fixture that reserves and fills only the native invocation and string-value packs. It has no realm.

Since F1 (function values), a callable getter result is a function value, and creating one calls the realm's
`js.object.init-function`. The fixture's getter resolver serves no realm call, so filling the callable row's getter
body stops with `unowned callable in actual getter control: js.object.init-function`.

This failed on main (313281866f) before #7415 touched the file, first at the getter's `name` string (no string
runtime in the fixture). #7415 passes the reserved string pack to the fill, as the program consumer does, and pins
the remaining limit by name. The pin is not a skip: the behaviour runs end to end, against node, in
`tests/issue-7354-o2-accessors.test.ts` (getters that return functions).

## Implementation Plan

- Give the fixture the realm's native call bindings through the path the program consumer already uses: the source
  object setup from `planNativeSourceObjectSetup` (src/backend/wasmgc/program/native-invocation-abi.ts) and the
  reconciliation in src/ir/program-consumer.ts.
  - `reconcileNativeCallBindings` is module-private and needs the physical setup plan plus a reserved realm.
  - Either expose a narrow, reusable entry point for it, or build the fixture on the consumer's own reservation of
    the realm. Do NOT add a second wiring path in the test.
- Then flip the callable row's pin back to the run assertion: `runtime.invoke(runtime.get(closure))` equals node's
  answer.

Acceptance:

- The callable row runs and matches node for decoded false and true.
- No test-only copy of the consumer's realm wiring.
- The number, boolean and false rows are unchanged.

## Second pinned row (2026-12-05, #7804's PR)

`tests/issue-3518-native-getter-results.test.ts` "preserves the returned capturing callable through actual C2
dispatch" now pins the same limit: it reserves the program's native string values through the resource-join path
(red since #7382 without them), and its fill stops at `js.object.init-function`. Its dispatch proof (a fresh
closure per evaluation, each returning 7) follows the pin in the same row. Once the fill passes, that row fails at
the pin; un-pinning it (replace the `toThrow` expectation with a plain fill call) is part of this issue.

## Third pinned fixture (2026-12-05, #7823)

`tests/issue-3518-native-mixed-object-access.test.ts`: both coordinate suites ("normal coordinates and UTF16 keys",
"displaced coordinates and actual UTF8 keys") stop while building their runtime.
`tests/helpers/native-mixed-object-access.ts` fills the source bodies through `fillPreparedPrimaryUnit` with a
resolver that has no string runtime, and since #7354 F1 (function values) those bodies carry `string.const` (function
names): "WasmGcEmitter: string.const runtime is unavailable". Each suite's row "builds the mixed runtime (pinned until
#7463)" asserts that error; the suite's other rows skip while it holds. Giving that fixture the program's string
runtime through the consumer's path is part of this issue; then delete the pin row and the `beforeEach` skip.
