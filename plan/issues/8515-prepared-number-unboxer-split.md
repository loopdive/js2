---
id: 8515
title: "Prepared IR path: reading a Number out of a dynamic value is a function small enough to inline"
status: done
completed: 2026-12-22
pr: 8516
assignee: ttraenkler/claude-lead
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7526, 7682, 8030, 8474, 8487]
---

# #8515 — the Number unboxer

## Problem (measured)

`__unbox_number` turns a dynamic value into a Number. It holds the arms of every primitive: null, both carriers of a
Number, a Boolean, a string's scanner, NaN. Its 101 bytes are more than V8 inlines into a small function: the engine
lets a function grow to about three to four times its own size (`--trace-wasm-inlining`: "not enough inlining
budget"). So a small hot loop calls it for every operand, and a larger function around the same loop was faster.

```js
function f(a, b, n) { var c = 0; for (var i = 0; i < n; i++) c = c - a * b; return c; } // calls it for a, b and n
```

Found in the review of #8474, where a smaller site for `+` was slower than main's written-out copy.

## Implementation Plan

1. `src/runtime/wasmgc/values/number-bodies.ts`: the test for a Number's two carriers (`i31`, the boxed double), the one for
   `null` and the conversion of the other kinds are one helper each. `buildUnboxNumberCarriersBody` is the carriers and a
   call of the rest, `buildUnboxOtherValueBody` (the rest) is `null` and the other kinds, and the legacy path's
   `buildUnboxNumberBody` is all three, instruction for instruction as before.
2. `src/backend/wasmgc/resources/native-values.ts`: one more function, `__unbox_number_rest`, last in the recipe, so no
   function declared before it moves. `src/backend/wasmgc/program/native-string-values.ts` captures it.

No caller changes, and no new operation in the IR. The legacy path keeps its one function.

### Acceptance criteria

- `x * y`, `x - y`, `x < y`, `Math.floor(x)` on dynamic values are faster, no measured program slower than 1.05 (one is, see the last
  row of the table).
- ToNumber of every kind of value answers as node.
- Code quality: the conversion of the other kinds exists once.

## Results

2026-12-22, main 8e571d10f4 against this change, target standalone, node v25.9.0. CPU time of the whole program, each run in
its own process, main and this change in turn, best of 9 with the ratio of the medians beside it. Nothing ran in the process
before the loop shown; "sees" is every kind of value the loop's operands take, from the first round on.

| loop over dynamic values | sees | main | now | best | median |
|---|---|---|---|---|---|
| `x * y` | 3, 4 | 121 ms | 42 ms | 0.35 | 0.33 |
| `x * y` | 3.5, 4.25 | 139 ms | 53 ms | 0.38 | 0.38 |
| `x - y` | 3, 4 | 124 ms | 43 ms | 0.35 | 0.35 |
| `a*b + a*b*b - a` | 3, 4 | 210 ms | 94 ms | 0.45 | 0.45 |
| 20 statements `c = c - a*b - k` | 3, 4, 2000 | 16 ms | 8 ms | 0.49 | 0.50 |
| three operands rotating, `var` / `let` | 3, 4.5, 5 | 91 / 85 ms | 40 / 62 ms | 0.44 / 0.74 | 0.43 / 0.70 |
| `x < y` / `i < x` | 3, 4 / 40 | 129 / 72 ms | 81 / 34 ms | 0.63 / 0.47 | 0.64 / 0.46 |
| `Math.floor(x)` | 3.5 | 76 ms | 36 ms | 0.47 | 0.46 |
| `mul(a, b)` / `add(a, b)`, a call per round | 3, 4 | 117 / 148 ms | 41 / 134 ms | 0.35 / 0.91 | 0.35 / 0.89 |
| `(a & b) \| (a ^ b)` | 3, 4 | 124 ms | 111 ms | 0.89 | 0.95 |
| Collatz | integers | 24 ms | 21 ms | 0.86 | 0.89 |
| `i++` on a dynamic value | integers | 214 ms | 209 ms | 0.98 | 0.94 |
| `A[k]`, a dynamic key | 3 | 140 ms | 139 ms | 0.99 | 0.95 |
| product of two arrays / insertion sort | Numbers | 366 / 253 ms | 361 / 256 ms | 0.99 / 1.01 | 0.99 / 0.99 |
| recursive `fib` / Mandelbrot (typed locals) | Numbers | 180 / 27 ms | 177 / 27 ms | 0.99 / 0.98 | 0.97 / 1.01 |
| `a * b` | `true`, 4 / `null`, 4 / `"3"`, 4 | 84 / 80 / 99 ms | 64 / 54 / 94 ms | 0.77 / 0.67 / 0.95 | 0.76 / 0.69 / 0.96 |
| 20 statements `c = c - a*b - k` | `true`, `null`, 2000 | 16 ms | 15 ms | 0.91 | 0.88 |
| three operands rotating | `true`, `null`, `false` | 80 ms | 53 ms | 0.66 | 0.68 |
| three operands rotating | `true`, 4, `null` | 74 ms | 52 ms | 0.71 | 0.72 |
| three operands rotating | `undefined`, `true`, `null` | 56 ms | 59 ms | 1.05 | 0.94 |
| `a*b + a*b*b - a` | `"3"`, `"4"` | 200 ms | 195 ms | 0.98 | 0.99 |
| `a*b + a*b*b - a` | `true`, `null` | 189 ms | 214 ms | **1.14** | **1.06** |

In rows whose operands never change, part of the gain is that the engine now moves the conversion out of the loop; the rotating
rows show what stays without that. The last row is slower: a Boolean or `null` costs one call more than before, since the second function
answers it.

**Without the optimising tier** (`node --liftoff-only`, best of 5, ratio of the medians): Numbers 0.95 and 0.98, `true * 4` 1.11,
`null * 4` 1.23, `"3" * 4` 1.05, `true`, `null`, `false` rotating 1.39, `true`, 4, `null` rotating 1.28, the last row above
1.64. The call shows there in full. It concerns the first calls of a function, before the engine optimises it.

Acorn's standalone corpus module, measured on the first version of this change (the Number part is the same since): 23 of 23
syntax trees and both API checks on both sides; paired parse, 120 samples a side after 20 warm-ups: median 38.1 and 37.5 ms,
best 31.4 and 31.6 ms: no difference shown.

**Bytes change in nearly every program, as intended.** In our 805 fixture programs 724 changed, all larger, 719 of them by 29
bytes and the others by 30, 30, 31, 37 and 41; +21,020 of 5,091,558 together (0.4 %); no verdict changed. That is no upper
bound: a program whose function numbers pass 127 pays a byte more per call
(`var a=[3,1,2];a.sort();a.push(4);var n=a.length;` grows by 55, 57,779 to 57,834). A program that never reads a Number out of
a dynamic value pays it too: the value functions are reserved together. A byte comparison between two sources needs this
change on both sides.

Semantics: 31 values of every kind through `*`, `-`, unary `-`, `|`, `>>>`, `<`, `++`, `--` and `Math.floor`, and seven
dynamic keys, as node. A BigInt that arrives at run time is the named run-time abort of main.

Census of the first version on the Prepared path (336 BigInt files and the 640-file control list: 402 pass, 238 skipped): same verdict and same
message on both sides, file by file.

## Not done

- A loop that packs its result into a dynamic value each round (`i++` on one, an accumulator) waits for the packing: #8487.
