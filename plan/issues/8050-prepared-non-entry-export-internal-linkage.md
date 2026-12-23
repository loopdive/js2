---
id: 8050
title: "Prepared: `export function` in a non-entry source is internal linkage, not a host boundary"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [7829, 7833]
---

# Only the entry's exports leave the program

## Problem (measured)

The presentation's declaration capture (`src/compiler/ir-program-presentation.ts`) refuses every `export function`
without a primitive signature in **any** source:
`non-numeric-boundary: complete synchronous numeric or Boolean function declarations are required`.

Only the entry's exports become Wasm exports. In another source, `export` only lets a sibling module import the
function, so the refusal blocks ordinary multi-module programs. #7833 fixed the entry's case only:
`exportsAsValue` requires `declaration.getSourceFile() === program.entrySource`.

Measured 2026-12-16 on main `90928f3`:

- The playground benchmark `website/playground/examples/benchmarks/dom.ts`, with `helpers.ts`, refuses with three
  such gaps in `helpers.ts` (`el`, `addBenchCard`, …) on target `gc` and on `standalone`.
- A JS driver module that writes `export function run(...)` behind a typed TS entry is refused. The same function
  exported through an `export { run }` list compiles, because the list path has no such gate. So the gate is
  inconsistent, not a semantic limit.

## Implementation Plan

Measured on main `61a975ed` (2026-12-16): the one-line presentation change from the first draft of this issue gets
past the gate, but the program then fails at physical setup (`body wrap results carries non-scalar IR type object`),
while the `export { wrap }` list form compiles. A second reader decides the same question: the contract lane
(`dynamicLane`, `src/ir/source-dynamic-contracts.ts`) treats every `export` modifier as a host-called function, so a
non-entry export lost the native lane.

Target structure: one predicate, two readers.

- `exportLeavesProgram(declaration, program)` in `src/ir/function-declaration-values.ts`, next to `exportsAsValue`:
  only an export of the entry leaves the program. `DynamicSourceInput.entrySource` is optional (unit tests build
  contracts without one); such an input keeps the old answer, every export leaves.
- The presentation's declaration capture (`src/compiler/ir-program-presentation.ts`) asks `exportsAsValue` only for an
  export that leaves; any other `export function` follows the unexported rule (`ordinary`).
- The contract lane's policy field `exportsAsValue` becomes `hostCalled`, the whole question in one place: the
  declaration has the `export` modifier, its export leaves the program, and it is not exported as its value. The
  memoised `exportedAsValue` stays, since `declarationsReadAsValues` reads it too.

Quality acceptance: no second "is this export external" test; no new branch in either reader beyond the predicate.

Acceptance:

- A test with a two-module program: a JS helper module that does `export function f(x) { ... }` (non-primitive),
  imported and called by a typed entry. It compiles on standalone and runs, exactly like its `export { f }` form.
- The entry's own `export function` behaves as before (#7829, #7833 tests pass).
- gc sample byte-diff IDENTICAL; `check:prepared-bytes` unchanged except where a previously refused program now
  compiles.
- No test262 IR-path regression.

## Result (2026-12-16, base main `61a975ed`)

- Regression test: `tests/issue-8050-prepared-non-entry-export-internal.test.ts` (fails on base, passes).
- `tests/issue-7829-prepared-carrier-exports.test.ts`: passes. `tests/issue-7833-prepared-export-function-carrier.test.ts`:
  6/7, the same generator case fails on base.
- gc byte-diff (`scripts/byte-diff-corpus.mts`, sample corpus): IDENTICAL, 2226 identical binaries.
- `check:prepared-bytes` (805 programs): one row changes, row 188 was refused with
  `complete synchronous numeric or Boolean function declarations are required` and now compiles.
- test262 IR path, standalone, `language/module-code` + `language/export` (222 files): 112 pass on base and branch,
  no per-test change.
- `tests/issue-7354-p-parameter-contracts.test.ts` pinned the old refusal of a call from another module
  (`complete synchronous numeric or Boolean function declarations are required`). That program now compiles with
  no abort body and runs as node does; the row became a positive test (a mutated check throws).
- `check:ir-fallbacks`: OK.

## Review (fresh-context adversarial, 2026-12-16)

Verdict PASS WITH NITS. Probes: a helper's export never becomes a Wasm export; `export default function` in a helper
works; entry re-exports (`export { f } from`, `export *`) stay refused at the export join; the entry's own
non-primitive export, async exports and gc stay refused.

| Finding | Resolution |
|---|---|
| The "no known entry" branch is dead | Rebutted: `DynamicSourceInput.entrySource` is optional and the #7354 P / Fa unit tests build contracts without it; the comment now says so. |
| `hostCalled` held only part of the question, the modifier test stayed in `dynamicLane` | Fixed: the modifier test moved into `hostCalled`. |
| The test did not check that the helper's function stays out of the exports | Fixed: the test asserts the export list is `["run"]` (runtime `__` exports aside). |
| Refusal labels move between buckets | Checked: `check:ir-fallbacks` OK. |
| Naming (`leaves`, `names`) | Fixed: `hostExport`, `name`. |
