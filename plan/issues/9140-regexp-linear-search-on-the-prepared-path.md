---
id: 9140
title: "A RegExp search that backtracks too long throws on the Prepared path"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: low
task_type: bug
area: runtime
language_feature: regexp
goal: core-semantics
related: [2723, 7369, 7699]
---
# #9140 — A RegExp search that backtracks too long throws on the Prepared path

## Problem

`/(a+)+b/.test("a".repeat(27))` is `false` in node and on the ordinary pipeline. On the Prepared path it threw
`RangeError: RegExp exceeded the native step budget`. The ordinary pipeline hands a search whose backtracking attempt
ran out of steps to a linear-time one (#2723); the realm's VM (`native-regexp-vm.ts`) passed `undefined` for both of
its functions. All 12 cases of `tests/equivalence/issue-2723-regex-linear-fallback.test.ts` fail for this reason on the
Prepared path (main e5d6d88621, 2026-12-24).

## Implementation Plan

Source: `src/codegen/regex-runtime/linear-search.ts` (#2723). Its bodies are already neutral instructions; only the
registration needs a `CodegenContext`.

- `src/runtime/wasmgc/values/regexp-linear-search-bodies.ts` (new): the five bodies, moved, with their signatures and
  names in the shape of `regexp-vm-bodies.ts`. `src/codegen/regex-runtime/linear-search.ts` keeps the registration.
- `src/backend/wasmgc/resources/native-regexp-linear-search.ts` (new): reserves and fills them in a realm.
  `native-regexp-vm.ts` passes the two handles on where it is asked to.
- `src/runtime/contracts/regexp-step-bound.ts` (new): which programs may need the linear search, so that a module
  without such a pattern does not carry it. A program is out where it is not linear-safe (a backreference, a lookaround
  or a loop over a body that can match nothing: it keeps the RangeError), or where a bound shows that no attempt runs
  out of steps:
  - it has no loop and few paths (`/foo|fox/`), or
  - wherever an attempt stands, at most one instruction accepts the next code unit, within 50 steps, which is what the
    budget grows by for a unit (`/ab+c/`, `/"[^"]*"/`). The budget grows up to 20 million units.

  A program that constructs a RegExp from a string always carries it.
- Duplicate removed: the opcodes of a linear-safe program stood in `linear.ts` and `linear-search.ts`; both now read
  `LINEAR_SAFE_OPS` of the bytecode contract, through one predicate beside the bound for the compiler's side.

Acceptance: the 12 cases equal node; the ordinary pipeline's bytes do not change; `/ab+c/.test(s)` keeps its bytes on the
Prepared path; no loss in the RegExp files of test262.

## Review

A review with fresh context (2026-12-24) found no wrong answer. Its points on quality:

- The bound's complement of a range list repeated the pattern parser's: both now call `complementRanges` of
  `src/shared/contracts/regexp-unicode-ranges.ts`, which takes the upper end.
- `__regex_linear_safe` was named and registered apart from the other four functions: its name is in
  `REGEXP_LINEAR_FUNCTIONS`, and the realm reserves and fills all five alike. The ordinary pipeline still registers it
  ahead of the others, because its VM asks for it first and the bytes there must not change.
- Two comments: why the compiler counts paths only up to a hundredth of the budget, and what `linearSearch` does.
- `isLinearSafe` in `src/codegen/regex/linear.ts` stays, as a call of `isLinearSafeProgram`:
  `scripts/dead-export-baseline.json` names it, the gate fails where a named entry is gone, and only main writes that file.

## Result

All 12 cases equal node, and so do `lastIndex`, named groups, non-ASCII text and a string put together at run time.
`/(a+)+\1c/` and `/(?=b|a)(a+)+c/` keep the RangeError, as they do on the ordinary pipeline.

| Measured on 2026-12-24, base e5d6d88621 | before | after |
| --- | --- | --- |
| `/ab+c/`, test in a loop, Prepared, bytes | 79,804 | 79,804 (same hash for the same program) |
| `/(a+)+b/`, test in a loop, Prepared, bytes | 79,821 | 81,934 |
| `/(a+)+b/.test("a".repeat(27))`, Prepared, bytes (with `-O`) | 63,144 (45,836) | 65,211 (47,388) |
| 2 million `/ab+c/.test`, best of 36, ms | 305 | 311 |
| 2 million `/(a+)+b/.test` within the budget, best of 36, ms | 983 | 978 |

- Seven RegExp programs on the ordinary pipeline, with and without `-O`: same hashes.
- `scripts/prepared-byte-identity.mts`, all 805 programs: no difference.
- 64 files of `test/built-ins/RegExp` on the IR path: 62 pass before and after, the same ones.
- The bound against the reference VM: 48,751 random patterns, of which it clears 24,052, on repeated text of 300 to 900
  units: none took more than 50 steps for a unit and 10,000 on top.
- Still open: a pattern with a backreference, a lookaround or a loop over a possibly empty body has no linear search
  (#2723, later slices), and a subject above 20 million units may meet the RangeError with a cleared pattern.
