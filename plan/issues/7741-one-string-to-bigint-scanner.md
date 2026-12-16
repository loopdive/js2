---
id: 7741
title: "One StringToBigInt scanner: fold the validating i64 scan and the exact limb scan"
status: backlog
sprint: Backlog
created: 2026-12-03
updated: 2026-12-03
priority: low
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: runtime
goal: ir-full-coverage
depends_on: [7731]
related: [7731, 7732, 6642, 6656]
---

# One StringToBigInt scanner

Found by #7731's adversarial review (2026-12-03). #7731 deliberately left the duplicate in place because it had to
keep legacy bytes identical.

## Problem

Two runtime builders scan the same grammar (§7.1.14 StringIntegerLiteral): whitespace, a decimal sign or a
`0x`/`0o`/`0b` prefix, then digits.

| Builder | Accumulates | Validates | Prefix letter test | Used by |
|---|---|---|---|---|
| `src/runtime/wasmgc/values/string-to-bigint-body.ts` | into i64, wrapping | yes | upper and lower case compared separately | `__bigint_ctor` |
| `src/runtime/wasmgc/values/bigint-wide-parse-body.ts` | exactly, into limbs | no | `\| 0x20` | `__bigint_ctor_carrier`, which runs it after `__bigint_ctor` (two passes); #7732's realm `BigInt(string)` |

## Implementation Plan (outline; measure before refining)

- Fold the two into one validating limb scan in `bigint-wide-parse-body.ts`. It takes an `onInvalid` arm and also
  answers the low 64 bits, so `__bigint_ctor` and `__bigint_ctor_carrier` make one pass.
- Delete the i64-only scan, or reduce it to a thin view over the fold.
- This changes legacy's emitted bytes, so it is a measured PR of its own: byte-diff the standalone sample and list
  every changed row.

## Acceptance criteria

1. One grammar implementation under `src/runtime/wasmgc/values/`.
2. test262 `BigInt` and StringToBigInt rows are unchanged on the standalone and IR lanes.
3. The `tests/issue-6642*` and `tests/issue-6656*` suites pass, along with #7732's Prepared BigInt tests.

## Also in scope: string idioms #7731 could not fold byte-identically

#7731 added `nativeStringBoundsInstrs` (`string-layouts.ts`) and `skipLeadingWhitespace` (`string-whitespace.ts`). It
folded every site whose instruction sequence is identical; these differ in order, so folding them moves bytes:

- `parseFloat`'s prelude in `src/runtime/wasmgc/values/parse-number-bodies.ts` (`buildParseFloatDefinition`) loads
  `data`, then `len`, then `off`, and adds them in the order `len + off`. The shared loader reads `off` before `len`
  and adds `off + len`. Folding changes the order of two `struct.get`s and two `local.get`s.

## Also worth folding: private instruction helpers

About 18 files under `src/runtime/wasmgc/values/` each define their own private `get`/`set`/`i32c` lambdas for
`local.get`, `local.set` and `i32.const`. That predates #7731, which only added more of them; #7731's release review
(2026-12-03) asked to note it rather than fold it there. One shared module would remove the copies with no byte
change.
