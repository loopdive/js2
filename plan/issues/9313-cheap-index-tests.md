---
id: 9313
title: "The test that an f64 is an index, and ToInt32, take most of the time of number loops"
status: in-progress
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8485, 8963, 8964, 9115, 9151, 9163]
assignee: "ttraenkler/claude-octane"
# 2026-12-25: five i64 operators are new members of the two operator unions, each with its row in the verifier and the
# folder. No other file can hold them.
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
  - src/ir/passes/constant-fold.ts
  - src/ir/prepared-program/program-middleend-ir.ts
---

# Cheap index tests and ToInt32

## Problem

With #9115 the arrays of navier-stokes and crypto are Wasm arrays of f64. Each access still asks whether its f64 key is an index:

```js
for (var i = 1; i <= width; i++)
  lastX = x[currentRow] = (x0[currentRow] + a * (lastX + x[++currentRow] + x[++lastRow] + x[++nextRow])) * invC;
```

`currentRow` starts at `j * rowSize`, and nothing in the program proves that `rowSize` is an integer: it comes from an argument.

### Measured on 48f5ef5b08

- **Where the time is** (sampling profile): in navier-stokes 70 % in `lin_solve`, 21 % in `advect` and `project`. In crypto 79 % in `am3`, 7 % in
  `montReduce`, 5 % in `bnpSquareTo`.
- **What in the loop:** the loop of `lin_solve` by hand in WebAssembly, ms for 20 passes over 128 x 128:

| Test of the key | min |
| --- | --: |
| `i32.trunc_sat_f64_s`, converted back and compared (today) | 5.71 |
| the same with the i32 out of `key + 1.5 * 2^52` | 1.86 |
| an i64 beside the f64, compared with the length | 1.33 |
| an i64 instead of the f64 | 1.32 |
| the last one, with the vector loaded once in front of the loop | 1.32 |

- **So the saturating conversion is the cost, not the f64.** V8 rounds, converts, converts back, compares and branches for it.
- The slow paths cost little: without any, navier-stokes goes from 11.1 to 10.7 ms.

### What #8963, #8964 and #9163 do for these programs

They compute numbers with a known range as i32 or i64, also across direct calls of functions that nothing else names. Here the start of every index is a captured variable,
a field or an argument of a function value, of which no range is known, so they change neither program. This issue handles the numbers
that no range is known of, and works behind them. Taken over from #8964: `rewriting.ts`, `usesOf`, `decidedComparisons` and the names of the i64 operators.

## Implementation Plan

1. `src/ir/analysis/index-variables.ts` (pure): which conversions only make an index, that is, their i32 counts only where
   `f64(i32(key)) == key` holds; and which variables a loop moves by a constant step and uses as keys.
2. `src/ir/passes/convert-indexes.ts`, behind the other number passes:
   - such a conversion takes the low bits of `key + 1.5 * 2^52`, which are the i32 if the key is one, and anything if not;
   - such a variable gets an i64 beside its f64. It is the index, or -2^62 where the start is no int32. An access is then one unsigned
     comparison of the i64 with the length. The f64 stays for the slow path and for every other use, so no result changes.
3. `emitWasmInt32Coercion`: the same addition in front, since nearly every operand is an int32.
4. `WordOperations.isExact` takes the product of integers that may be -0: only its word is read there, and that is 0.
5. `ProvenArray.write` tests against the length first. The limit of the vector only matters for an index behind the end.

- **Exactness:** the test stays `f64(i32) == key`, whatever the i32 was made from. Steps are at most 1024, so the i64 of a key that is no
  int32 needs 2^52 steps to get near an index, and a f64 needs 2^43 to round.
- **Quality criterion:** one pure analysis and one pass, each below 250 lines; no new instruction kind; `usesOf` and the rewriting
  helpers exist once, and `narrowIntegers` uses them too.
