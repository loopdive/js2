---
id: 8695
title: "Prepared path: the length or the equality of a computed string crashes the compiler where the program has no string literal"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
assignee: ttraenkler/claude-linear-neutral
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: strings
goal: ir-full-coverage
sprint: current
related: [7354, 7702]
---

# #8695 — `String(n).length` crashes the Prepared WasmGC compile

## Problem

```ts
export function run(n: number): number { return String(n).length; }
```

On main 4d55a254a3 the Prepared path (`standalone`) accepts the body and then throws while it writes it: `WasmGcEmitter:
string.len runtime is unavailable`. `String(n) === String(n + 1)` throws the same for `string.eq`, and
`String(n) ? 1 : 0` for the length it reads. With any string literal in the program (`const e = "x"`) all of them work.
`linear` refuses each by name (`__ir_number_to_string` cannot be reserved); that stays.

Both targets refuse a program whose only string is the parameter of a function that nothing calls, by name:
`function len(s: string): number { return s.length; }` beside any `run` ends in `body len params carries non-scalar IR type
string; physical carrier materialization is not available`. The missing resources hold the string type too.

## Cause

`planNativeStringValuePhysical` (`src/backend/wasmgc/program/native-string-values.ts`) plans no string resources when
the program has no number boundary, no realm, no literal and no concatenation. The resolver that writes the bodies
(`preparedNativeStringResolver`) realises four operations on those resources: the literal, the concatenation, the
equality and the length. The question asked for two of the four.

## Implementation Plan

- "None" in `planNativeStringValuePhysical` also requires that no executable `string.eq` and no `string.len` is in the
  demands. `selectNativeValueResources` (#8682) answers both through one local predicate, the length as its new field
  `lengths`.
- No new resource: the length reads a field of the string type, the equality has its own row in the plan already.

### Acceptance

- The programs above answer what JavaScript answers.
- The program with the uncalled `len` compiles on both targets.
- No program that compiled before changes a byte.
- Quality: one predicate for both operations; the condition names the operations of the resolver, no special case for
  `String(n)`.

## Result

Measured 2026-12-23 on this branch against main 4d55a254a3, with `compilePreparedBenchmark` in Node.

- `String(12.5).length` is 4, the sum of the lengths of 0 to 11 is 14, `String(0) ? 1 : 0` is 1, and the two equalities are
  false and true. All five threw in the compiler before (`tests/issue-8695-computed-string-operations.test.ts`).
- Without the question for the length five of the seven tests fail, without the one for the equality the other two.
- `scripts/prepared-byte-identity.mts`, 805 programs: this change alters none.
- `linear` asks the same plan and gains one shape: the program with the uncalled `len` was refused there and on
  `standalone`, and is now a module of 87 and 135 bytes that answers right (the same with `===` and with a truth test of the
  parameter; measured against main 6fa09e99ad). `String(n)` keeps its named refusal of `__ir_number_to_string`.
