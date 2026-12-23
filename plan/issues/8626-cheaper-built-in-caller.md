---
id: 8626
title: "Prepared path: `===` with a built-in on the right compares references everywhere, also in the built-in caller"
status: done
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 8455, 8509, 8523]
---

# A cheaper built-in caller

A call through a value that is a built-in, `var f = Array.isArray; f(x)`, goes to `__realm_builtin_caller`. Since #8455 that
function is a ladder: it compares the callee with every built-in the program holds and calls the one that matches.

Each comparison is a call of `__js_strict_eq`, the general `===`, which first tests for strings, numbers and other
primitives. The right side is always a built-in, an object, so a comparison of references gives the same answer.

#8523 sends more calls this way: `f(o, "x")` with a built-in `f` went from 24.6 to 35.0 ms for 100,000 calls.

## What it could give

Two changes were patched by hand in the finished modules of #8523 (4e03f418be): the comparison of references, and the reads
of three arguments in front of the ladder, which only Function.prototype's `call`, `apply` and `bind` use. Median of 21 runs
in milliseconds, 2026-12-22, shared machine:

| Program | Round | #8523 | references | argument reads |
|---|---|---|---|---|
| `Object.getOwnPropertyDescriptor` through a value, 6 built-ins, 3 million calls | 21:55Z, load 8 | 601 | 478 | 593 |
| | 21:57Z, load 11 | 878 | 693 | 893 |
| `Object.defineProperty` through a value, 6 built-ins, 3 million calls | 21:55Z | 722 | 584 | 687 |
| | 21:57Z | 854 | 675 | 817 |
| `Array.isArray` through a value, 40 built-ins, 1 million calls | 21:55Z | 974 | 321 | 875 |
| | 21:57Z | 543 | 174 | 510 |

The comparison of references is faster in every round. The argument reads show no clear gain, so they stay as they are.
(An earlier measurement of both changes together, 7 runs at 19:38Z, was undecided: 775 to 694 ms and 873 to 880 ms.)

## Implementation Plan

The comparison of references exists: `readIdentityComparison`, rule `proven` (`src/backend/wasmgc/program/receiver-paths.ts`),
for a right side that is a built-in's getter. `fusePropertyConsumers` applies it only where the left side comes from a
property read, and skips a function without such a read. Neither condition is needed: an object on the right alone makes `===`
a comparison of references.

| Module | Change |
|---|---|
| `src/backend/wasmgc/program/fused-property-numbers.ts` | the condition on the left side goes; no function is skipped |
| `src/backend/wasmgc/program/receiver-paths.ts` | `receiverPaths` always answers; its early exit for a function without a property read goes |

- No new intrinsic, helper or pass.
- `tests/issue-7999-prepared-field-identity.test.ts` counts how often `receiverPaths` asks whether a call is a property read:
  once now, not twice, because the early exit no longer asks.
- It reaches every comparison with a built-in, not only the ladder.

Acceptance

- Correctness: the test files of #7557, #7560, #7984, #7999, #8455 and #8523 pass. Typed output and the JS host
  byte-identical.
- Speed: calls of a built-in through a value get faster in the median; no loop and no compile gets slower.
- Size: no program grows by more than the one shared comparison and a byte per call of it.
- Quality: fewer conditions, no second comparison of references.

## Result

Measured 2026-12-23, 07:26 to 07:28Z, on PR 8580 (d451903785, with main 0ed08579e9) and with this change on it. Shared machine,
load 9 to 10. Calls of a built-in through a value, median of 21 runs in milliseconds:

| Program | Round | PR 8580 | this change |
|---|---|---|---|
| `Array.isArray`, 8 built-ins, 3 million calls | 1 | 198 | 109 |
| | 2 | 257 | 157 |
| `f.call("abcd", 1)` with `f = String.prototype.slice`, 8 built-ins, 3 million calls | 1 | 798 | 682 |
| | 2 | 704 | 623 |
| `Array.isArray`, 40 built-ins, 1 million calls | 1 | 598 | 303 |
| | 2 | 387 | 227 |

- The gain is 39 to 49 % for `Array.isArray` and 12 to 15 % for `slice`, which does more itself.
- No general `===` with a built-in on the right is left in these programs: 12 of 16 calls go in the first two, 567 of 2,742 in the
  third. They call one shared comparison of references.
- **Compile time does not change.** CPU of 3 fresh processes each on 2026-12-22, on #8523 at 4e03f418be: the program with 40
  built-ins 19.0, 19.0, 18.0 s and 18.2, 18.9, 18.8 s; `Object/defineProperty/15.2.3.6-4-100.js` 7.2, 7.0, 6.9 s and 6.6, 6.8, 7.1 s.
- **Size:** 64 to 66 bytes more in five test262 files, 12 bytes in the first two programs, 615 bytes (0.07 %) in the third: one
  shared comparison, and one byte more per call of it.
- Byte-identical: typed code (`standalone` and Prepared), untyped code for the JS host, a Prepared program without a built-in.
- **The limit:** the pass runs only in a program that reads a property of an untyped value. `var f = Array.isArray; f(1)` alone
  is byte-identical and keeps the general `===`.
- **Not with the option `exceptionKindExport`,** which the test262 runner sets: since PR 8319 it switches the whole step off that
  this pass belongs to. That is repaired in an issue of its own. The numbers above are without the option, as users compile.
