---
id: 9313
title: "The test that an f64 is an index, and ToInt32, take most of the time of number loops"
status: in-review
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
   - such a variable gets an i64 beside its f64. It is the integer, or -2^62 where that is unknown. An access is then one unsigned
     comparison of the i64 with the length. The f64 stays for the slow path and for every other use. A step computes an unknown one again
     from the f64, because a step can lead to an index: `1e-20 + 1` is 1, and 2147483648 comes to 0 in steps of 1024.
3. `emitWasmInt32Coercion`: the same addition in front, since nearly every operand is an int32.
4. `WordOperations.isExact` takes the product of integers that may be -0: only its word is read there, and that is 0.
5. `ProvenArray.write` tests against the length first. The limit of the vector only matters for an index behind the end.

- **Exactness:** the test stays `f64(i32) == key`, whatever the i32 was made from. Steps are at most 1024, so a number needs
  2^43 of them from an int32 to where f64 rounds and the i64 does not.
- **Quality criterion:** one pure analysis and one pass, each below 250 lines; no new instruction kind; `usesOf` and the rewriting
  helpers exist once, and `narrowIntegers` uses them too.

## Result (2026-12-25)

CPU µs per run, minimum / median, node 22, every build in its own process, builds alternating, 4 rounds of 40, shared box at load 22 to 25.
V8 ran right after, 2 processes of 20.

| Program | base 48f5ef5b08 | here | V8 |
| --- | --: | --: | --: |
| navier-stokes | 16382 / 17579 | 7740 / 10162 | 3016 / 3407 |
| crypto | 25232 / 26503 | 10597 / 16686 | 9106 / 9568 |

- V8's crypto is 3933 / 4005 in the table of #9151, so the gap of crypto depends on the series. Medians here jump between two speeds.
- **ToInt32** gives nothing alone on the base; on top of the cheap index tests crypto went from 17.1 to 11.6 ms (minimum, one series).
- **Module size**, raw: navier-stokes 215123 to 221006 bytes, crypto 388485 to 403138; after `wasm-opt -O4` 167044 to 171216 and
  326204 to 337458.
- **Found while testing:** the first version kept "no index" through all steps, so an array read at 2147483648, moved by -1024, missed
  element 0. Now each step asks again; navier-stokes is about 2 % slower for it.

### Left out

- The slow paths stand inline at each access. Without them navier-stokes went from 6534 / 9994 to 4674 / 5295 (a build with wrong results, so
  an upper bound). One shared function for them is the next step.
- Arguments of `am3` and `lin_solve` arrive boxed, and the digits of crypto are not proven to be int32.
- Ordinary vectors (`emitVecIndex`) keep the saturating conversion: their slow path reads the saturated index.
