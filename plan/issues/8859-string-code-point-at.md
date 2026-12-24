---
id: 8859
title: "Prepared path: String.prototype.codePointAt"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
language_feature: string-methods
goal: ir-full-coverage
sprint: current
parent: 7661
related: [7693, 8129, 8328, 8855]
# One row of the table of native String methods.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# String.prototype.codePointAt answers on the Prepared path

## Problem

The realm lists `codePointAt` without an algorithm. A call through a value aborts at run time ("call through a value of a
built-in the realm cannot call"); a call on a string aborts as "js.closure.call:1 in a program that creates no function
value" (main 28a1e72926, 2026-12-23). json5 and string-width call it.

## Implementation Plan

- `NATIVE_STRING_PROTOTYPE_ALGORITHMS` (`native-realm-catalog.ts`): one row, `codePointAt`.
- `src/ir/program/dynamic-string-code-point.ts` (new): the method, next to `dynamic-string-repeat.ts`, as an algorithm row
  of `string-method-algorithms.ts`.
- `string-operands.ts` already reads the surrogates at a position for the String iterator (`codePointWidth`). That read
  becomes `surrogatesAt`, which the width and the new value (`codePointValue`) share. No new runtime callable: the code
  units come from `js.object.string-char-code-at`, as `charCodeAt`'s do.

Acceptance: Node's answers for every index of strings with pairs, lone and reversed surrogates, the conversions' order and
errors; the String iterator keeps its bytes. Quality: one place that knows the surrogate ranges for a read.

## Result

- `scripts/prepared-byte-identity.mts`: all 805 outcomes are those of main (28a1e72926 against 34d871efcf, 2026-12-23).
- Speed, a loop over 12,500 code units, 200 times, best of 7: `codePointAt` 148 ms, `charCodeAt` 137 ms on the same route.
  On this path a `string` annotation changes neither: both calls take the dynamic route.
- npm corpus: string-width 0/3 before, 3/3 after (2026-12-23).
- Left: `at`, `padStart`, `padEnd`, `normalize`, `replaceAll`, `matchAll` and the well-formed pair have no algorithm yet;
  `replaceAll` and `matchAll` have open PRs.
- `normalize`, analysed only: the legacy compiler has the algorithm (`src/codegen/normalize-native.ts`) and generated
  Unicode 17 tables (`normalize-tables.ts`, 232 kB of source). As constants they are about 42 kB of Wasm for NFC and NFD
  and 124 kB with the compatibility forms; data segments would be smaller. The builder takes legacy's `CodegenContext`,
  so the realm needs it split from its emission first.
