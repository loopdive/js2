---
id: 10155
title: "`|` of two constant words is folded to 1"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: critical
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: bitwise operators
goal: correctness
related: [7682, 10062]
---

# #10155 — Constant bit masks

## Problem

On main 95f5e2ddcf (2026-12-27) this finds the entry with the bits 1 instead of the one with the bits 512, on both
backends. The constants must be numbers in the source; names of variables are not affected.

```js
Stack.prototype.find = function () {
  for (var i = this.items.length - 1; ; i--) { var e = this.items[i]; if (e.bits & (256 | 512)) return e; }
};
```

`src/ir/analysis/operator-results.ts` folded `i32.and` and `i32.or` as `&&` and `||` of booleans, also for words:
`256 | 512` became true, which is 1, and `2 & 1` true as well. The search of arrays from the end (#7682) computes its mask
with `i32.or`. Found in Acorn, whose `currentVarScope` then rejects `return` in a function.

## Implementation Plan

- `operator-results.ts`: `i32.and` and `i32.or` answer the word that Wasm computes, and a boolean only for two booleans.
  Reuses `i32Arith`.
- Removes `i32Cmp`, which `i32CmpSigned` repeats.

Correct when the folder's answers equal those of Wasm and the search agrees with Node on both backends. Clean when each
operator stays one row of the table and no helper is added beside the one replaced.

## Result

`tests/issue-10155-constant-bit-masks.test.ts`: 9 rows; 5 fail without the change.
