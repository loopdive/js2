---
id: 8515
title: "Prepared IR path: reading a Number out of a dynamic value is a function small enough to inline"
status: in-review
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

1. `src/runtime/wasmgc/values/number-bodies.ts`: `buildUnboxNumberOrBody`, a Number's two carriers (`i31`, the boxed
   double), and a call of the rest for any other value. `buildUnboxNumberBody` stays as it is and is the rest's body.
2. `src/backend/wasmgc/resources/native-values.ts`: one more function, `__unbox_number_rest`, last in the recipe, so no
   function declared before it moves. `src/backend/wasmgc/program/native-string-values.ts` captures it.

No caller changes, and no new operation in the IR. The legacy path keeps its one function.

### Acceptance criteria

- `x * y`, `x - y`, `x < y`, `Math.floor(x)` on dynamic values are faster, no measured program slower than 1.05.
- ToNumber of every kind of value answers as node.
- Code quality: the conversion of the other kinds exists once.

## Results

2026-12-22, main 8e571d10f4 against this change, target standalone, node v25.9.0. CPU time of the whole program, each run in
its own process, main and this change in turn, best of 9 (best of 7 in the second table). Nothing ran before the loop
shown but the program's own first calls; the function saw no other kinds of value.

| loop over dynamic values | main | now | ratio |
|---|---|---|---|
| `x * y`, integers / fractions | 121 / 140 ms | 43 / 52 ms | 0.36 / 0.37 |
| `x - y` | 126 ms | 44 ms | 0.35 |
| `a*b + a*b*b - a` | 217 ms | 97 ms | 0.45 |
| `x < y` / `i < x` | 130 / 76 ms | 79 / 34 ms | 0.61 / 0.44 |
| `Math.floor(x)` | 74 ms | 35 ms | 0.47 |
| `mul(a, b)` / `add(a, b)`, a call per round | 123 / 152 ms | 43 / 138 ms | 0.35 / 0.91 |
| `(a & b) \| (a ^ b)` | 118 ms | 106 ms | 0.90 |
| `true * 4` / `null * 4` / `"3" * 4` | 91 / 84 / 96 ms | 67 / 57 / 92 ms | 0.74 / 0.68 / 0.95 |
| `i++` on a dynamic value | 231 ms | 226 ms | 0.98 |
| `A[k]`, a dynamic key | 149 ms | 149 ms | 1.00 |
| recursive `fib` | 176 ms | 178 ms | 1.01 |
| Mandelbrot (typed locals) | 30 ms | 30 ms | 0.99 |

In the first rows the operands never change, so part of the gain is that the engine now moves the conversion out of the
loop. Where they change in every round:

| loop | main | now | ratio |
|---|---|---|---|
| three operands rotating, `var` / `let` | 96 / 91 ms | 44 / 63 ms | 0.46 / 0.70 |
| Collatz | 26 ms | 22 ms | 0.86 |
| product of two arrays / insertion sort | 353 / 259 ms | 355 / 260 ms | 1.00 |

Acorn's standalone corpus module: 2,980,434 to 2,980,501 bytes, 23 of 23 syntax trees and both API checks on both sides;
paired parse, 120 samples a side after 20 warm-ups: median 38.1 and 37.5 ms, best 31.4 and 31.6 ms: no difference shown.

**Bytes change in nearly every program, as intended.** Byte fixture, 805 programs: 724 changed, all larger, 719 of them by 64
bytes, +46,360 of 5,091,558 together (0.9 %); no verdict changed. A byte comparison between two sources needs this change on
both sides. The five others: +76 of 51,096 (row 214), +72 of 5,790 (54), +66 of 36,967 (73), +65 of 49,429 (582) and +65 of
58,775 (804). A program that never reads a Number out of a dynamic value pays it too: the value functions are reserved
together.

Semantics: 31 values of every kind through `*`, `-`, unary `-`, `|`, `>>>`, `<`, `++`, `--` and `Math.floor`, and seven
dynamic keys, as node. A BigInt that arrives at run time is the named run-time abort of main.

Census on the Prepared path (336 BigInt files and the 640-file control list: 402 pass, 238 skipped): same verdict and same
message on both sides, file by file.

## Not done

- A loop that packs its result into a dynamic value each round (`i++` on one, an accumulator) waits for the packing: #8487.
