---
id: 8072
title: "Prepared `String.prototype.repeat`: reuse the shared error and emit helpers (follow-up to #8055)"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: low
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [8055, 8073]
---

# The repeat lowering and kernel duplicate shared helpers

## Problem

A fresh-context review of #8055 (PR #8135) found three quality nits:

1. `src/ir/program/dynamic-string-repeat.ts` builds its RangeError arm by hand (message text, `rangeErrorOf` over a
   hand-built builder adapter, then the `undefined` answer), the same shape as `typeErrorAnswer` in
   `dynamic-realm-calls.ts` for another error contract. `dynamic-bigint.ts` writes the TypeError version of that arm by
   hand four times (`typeErrorThen(errors(b), …, b.unreadAnswer(instr, r, CARRIER))`).
2. `src/runtime/wasmgc/values/string-repeat-body.ts` defines its own `local.get` helper, spells the doubling loop as a
   raw `block`/`loop`, and reads `$NativeString` fields by raw index, while `emit-idioms.ts` (`localGet`, `localSet`,
   `localTee`, `i32Const`, `whileLoopInstrs`) and `string-layouts.ts` (`NATIVE_STR_FIELD_LEN/OFF/DATA`) already provide them.
3. Nothing says why the lowering converts the count itself instead of letting the realm kernel do it.

There are also three repeat kernels (`__sh_str_repeat` in `src/stdlib/strings.ts`, the linear `__str_repeat` in
`src/codegen-linear/string-repeat.ts`, and the #8055 native body). Their merge is filed as #8073.

## Implementation Plan

- `dynamic-realm-calls.ts`: `realmErrorAnswer(b, contract, instr, message, result)` is the error arm answering
  `undefined`, over `realmErrorThen`. `typeErrorAnswer` becomes `realmErrorAnswer` with `REALM_TYPE_ERROR`, and its
  callers are unchanged.
- `dynamic-string-repeat.ts`: the RangeError arm is `realmErrorAnswer(b, "js.object.create-range-error", …)`. A
  comment on the `toNumber` line explains why: the range tests need the count as an f64, and the kernel takes an i32.
- `dynamic-bigint.ts`: the four constant-message TypeError arms become `typeErrorAnswer` (`unreadAnswer` of the
  carrier is the same `js.value.undefined`). `errors(b)` stays for the two errors with a message computed at run time
  (`syntaxErrorOf` / `rangeErrorOf` over a text value), which `realmErrorAnswer` does not cover.
- `string-repeat-body.ts`: the body uses `localGet`/`localSet`/`localTee`/`i32Const`/`whileLoopInstrs` and the
  `NATIVE_STR_FIELD_*` constants and emits the same instruction sequence. `counterLoopInstrs` does not fit: the loop
  doubles `filled` rather than stepping by a constant.
- **Correctness criteria:** test262 `built-ins/String/prototype/repeat` stays 16/16 on the IR path;
  `check:prepared-bytes` is unchanged except possibly repeat programs; built-ins/BigInt verdicts are unchanged.
- **Code-quality criterion:** no hand-built error arm or local emit helper left in the two repeat files; net fewer
  lines.

## Result

Regression tests: `tests/issue-8055-prepared-string-repeat.test.ts`, `tests/issue-7732-prepared-bigint.test.ts`,
`tests/issue-7087-native-string-repeat-kernel.test.ts` (18/18 pass).

Measured 2026-12-16, base `origin/main` `0af7bfaaea` vs branch:

| check | base | branch |
| --- | --- | --- |
| test262 IR standalone `built-ins/String/prototype/repeat` | 16/16 | 16/16 |
| test262 IR standalone sample (`String/prototype/repeat` + `built-ins/BigInt`, 93 files) | 33/93 | 33/93, no per-test change |
| `check:prepared-bytes` (805 rows) | — | identical (no repeat program in that corpus) |
| Prepared standalone `"ab".repeat(3)` probe (`.tmp/rep.mts`) | sha256 `2acfb876…` | identical |
