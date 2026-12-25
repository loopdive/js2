---
id: 9381
title: "A small function that calls itself takes copies of its own body"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8351, 8888, 9027]
---

# #9381 — small recursive functions

## Problem

`fib(n)` as `n < 2 ? n : fib(n - 1) + fib(n - 2)` already compiles to nothing but a comparison, two calls and an
addition of numbers. What is left is the cost of the calls. `inlineSmall` copies small functions into their callers, but
no recursive one.

A trial by hand (V8, `fib(35)`, 2026-12-25): 64.8 ms as it is, 34.7 with one level of the calls replaced by the body,
27.3 with two, 23.7 with three, 21.7 with four.

## Implementation Plan

- `src/ir/passes/unfold-recursion.ts` (new): `unfoldRecursion(fn, levels, registry)` puts the function's original body in
  the place of its calls of itself, once per level. It stops before a level that would make the function larger than 160
  instructions, and takes only bodies of at most 16 operations. A function that also comes back to itself by way of
  another one stays as it is (`analysis/reentry.ts` tells): the copies save no frame on that way and make each larger.
- `src/ir/passes/inline-small.ts`: the copy itself is `inlineIntoFunction`, as for every other function. What the module
  says about a callee (recursive, shared boundary) moves out of `inlineBody`, which now takes the callee and a limit
  instead of seven parameters, so that both passes ask it.
- `src/ir/prepared-program/program-middleend-ir.ts`: runs last, on the final types of the function.
- `src/shared/contracts/build-preference.ts`: `recursionLevels`, 3, and 0 for a compact build.

Acceptance: programs whose functions change their parameters, have effects between their calls, throw, or call each
other answer as the JS engine does, on both backends. No recursion gets less deep. Quality: no second copier.

## Result

WasmGC, wasm-opt O3, best of 7 (`fib(35)`) or 9 runs, 4-core cloud machine, 2026-12-25:

| program | main f7fb04cf | this change | the JS engine |
| --- | --- | --- | --- |
| `fib(35)` | 64.8 ms | 25.4 ms | 83.4 ms |
| `fib(30)` with `if … return` | 3.8 ms | 2.3 ms | 8.4 ms |
| `fib(30)` with two base cases | 4.3 ms | 3.2 ms | 7.6 ms |
| binomial numbers, `c(23, 10)` | 4.8 ms | 3.7 ms | 7.9 ms |
| `tak(21, 12, 6)` | 0.34 ms | 0.24 ms | 0.72 ms |
| `ack(3, 8)` | 4.0 ms | 4.0 ms | 10.8 ms |

- A module grows by 120 to 640 bytes for each such function after wasm-opt O3, and by up to 1.6 kB without it.
- A function that is mostly called with a value it answers at once gets slower: `m(n) = n < 1 ? n : m(n - 1) + 1` with
  `n = 1` is as fast after wasm-opt, but takes 22 ms instead of 6 for 9 million calls without it, since its frame is
  larger; one with two calls takes 1.2 to 1.5 times as long.
- The recursion gets deeper: `sum(n)` as `n === 0 ? 0 : n + sum(n - 1)` reaches 62,675 calls instead of 53,723.

Not covered: functions with a loop in them, a function that is a closure or a `const` arrow function (its call is not a
direct one), and bodies that read objects of unknown shape, which are larger than 16 operations.

## Review

An independent review ran 366 programs on each backend against the JS engine and main, of which the pass changed 110. No
answer differed. It found that a function which also recurses through another one overflowed the stack earlier (4,395
calls instead of 6,152) and got up to 2.5 times slower; such a function is left alone now. It also found that a level was
copied in part where a function calls itself four times, and that no test looked at a build. Both are fixed.
