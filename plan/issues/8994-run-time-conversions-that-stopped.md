---
id: 8994
title: "Prepared path: conversions of Symbols, BigInts and radixes that ended at the run-time abort"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
loc-budget-allow:
  # 2026-12-24 (#8994): one selector row of the one positional list, with its import.
  - src/runtime/contracts/native-realm-catalog.ts
related: [7655, 7732, 7934, 8653, 8752, 8903]
---

# #8994 — Conversions that ended at the run-time abort

## Problem

Of 1,294 ES2020 and ES2022 test262 files open on 2026-12-24 (CI run of `cbb0964c`), 77 stop in
`js.value.unsupported_at`. Four conversions account for the ones no other lane has claimed:

1. `Symbol.prototype[@@toPrimitive]` has no body, so every conversion of a Symbol object stops: `Object(sym) + 0n`.
2. A radix known only at run time that is not an integer from 2 to 36: `0n.toString(r)`.
3. `sort` of a BigInt typed array without a comparator.
4. A property key that is an object whose primitive is a Symbol: `o[{ toString() { return sym; } }]`.

String `at`, match indices and own keys of typed arrays are #8902 and #8903.

## Implementation Plan

1. An identity rung beside `Symbol`'s in `heldBuiltinRungs`, answered by `thisFamilyValue`, where the program can make a
   Symbol object. The id's selector is appended; `PRIMITIVE_FAMILY_BASE` leaves it out, so other programs do not hold it.
2. `runTimeRadix` converts with `truncatedNumber` and answers the RangeError. It drops its per-kind chain, the abort and
   the `method` parameter that only named the abort.
3. `TYPED_ARRAY_ORDER` compares two BigInts with `js.object.bigint-compare`, which the comparison operators use.
4. `keyOf` replaces `keyTextOf`: ToPropertyKey answers a carrier, a string or the Symbol. `toStringArm` loses the
   callback parameter that only the abort used, and `propertyKeyKinds` replaces two copies of the same filter.

Acceptance: the four forms agree with node; no test262 file is lost; programs without these forms keep their bytes; no
new abort and no second copy of a conversion.

## Result

Measured on main `6d5c829af`, 2026-12-24, IR path, standalone:

- 38 of 637 files newly pass, none is lost. The 637 are the 77 above and a random sample of 560 from the directories
  that use these conversions.
- The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes as before.
- A program that holds Symbols tests the converted key once more. Four million `o[k]` reads, one key in four a Symbol:
  221 to 235 ms before, 232 to 243 ms after (three runs each); that program grows by 1.9 % (99,005 to 100,891 bytes).
- Still a named stop: an object as key on a primitive receiver, `Object.getOwnPropertyDescriptor(Symbol.prototype,
  Symbol.toPrimitive)`, and a computed key on `arguments`.
- `tests/issue-8994-run-time-conversions.test.ts` compares the four forms with node. `++o[key]` is left out: V8 converts
  such a key twice, the specification (§13.4.4.1) and this path once.

A call of a value that is not callable, which #7557 expected to be refused, compiles on main and now has to agree with
node. Tests that expected the four aborts now expect node's answer (#7350, #7557, #7934, #8653, #8752).
