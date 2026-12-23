---
id: 8052
title: "Prepared linear: `runtime callable __ir_array_literal has no canonical declaration` crash"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: compiler
sprint: current
goal: backend-agnostic-ir
parent: 8046
---

# The linear backend throws on an array literal

## Problem (measured)

Measured 2026-12-16 on main `90928f3`, with the #8050 change applied:

- Input: `benchmarks/suites` as type-stripped JS behind a typed TS `run()` entry (see #8046),
  `compileMulti(…, { target: "linear", wholeProgram: prepared-program-required })`.
- The first benchmark compiled for linear, `array/push-pop`, **throws** from `src/compiler/ir-program-driver.ts:25`:

```
IrProgramDriverInvariantError: runtime callable runtime|18:__ir_array_literal has no canonical declaration
  code: 'unknown-function-ref', stage: 'resolve', unit: …bench.mjs:root:top-level-function:0
```

The same program compiles on standalone (WasmGC).

## Implementation Plan

Measured on main `8705b0ba` with `.tmp/suite-probe.mts linear` (the #8046 suite probe): 5 of 24 benchmarks throw
`runtime callable runtime|18:__ir_array_literal has no canonical declaration` (`array/push-pop`, `array/reverse`,
`mixed/matrix-multiply`, `mixed/sieve`, `string/startsWith-endsWith`).

Root cause: `prepareOrdinaryObjectAccessResolver` answers `preparedRealmLiteral` on every lane, so `lowerArrayLiteral`
lowers each owned array literal through `lowerPreparedArrayLiteral` (#7579) into a call of `ARRAY_LITERAL_HELPER`.
Only the native dynamic lane (WasmGC standalone) runs the dynamic-value legalization that rewrites that call into
ArrayCreate and defines (`dynamicArrayLiteral`). Linear has no dynamic carrier (`js.number.box` is unavailable there)
and no `vec` on the Prepared path (with the realm literal switched off it refuses with `resolver cannot register vec`),
so no linear array-literal implementation exists to declare. The helper call reached the program driver undeclared.

Fix (module `src/ir/prepared-array-literal.ts`, next to the existing spread refusal):

- `lowerPreparedArrayLiteral` refuses the unit by name (`array-representation-unsupported`,
  `array literal on a lane without the realm's array`) unless `onPreparedDynamicLane(host)`; the same lane predicate
  the other Prepared lowerings ask (`dynamic-comparison-lowering.ts`, `switch-dispatch.ts`). The two refusals share one
  throw. A real linear implementation needs the dynamic carrier on linear first: out of scope here.

Acceptance:

- `array/push-pop` (JS form) on linear is refused with a named gap instead of throwing; standalone unchanged.
- Regression test `tests/issue-8052-prepared-linear-array-literal.test.ts`.
- Code quality: one lane check at the literal's own lowering, reusing `onPreparedDynamicLane`; no new helper.

## Result

- Suite probe, linear: 0/24 pass before and after; THROW rows 5 -> 0 (all five are now the named refusal
  `run:array-representation-unsupported`). Standalone probe unchanged (3/24).
- `check:prepared-bytes`: see the PR body.
