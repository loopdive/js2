---
id: 9938
title: "WASI: ask for the exact type of an object first"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: optimizer
goal: performance
related: [8461, 8977, 9027]
assignee: "ttraenkler/claude-wasmtime-gap"
---

# #9938 — WASI: ask for the exact type of an object first

## Problem

Measured on 2026-12-27 on `69bdfd201`, Wasmtime 52.0.1 against V8 in Node 25.9: the WasmGC build of bundled Acorn takes
279 ms for a parse and 241 ms for a walk of the tree in Wasmtime, 93 and 65 ms in V8.

`ref.test` and `ref.cast` against a type that can have subtypes compare the type in place only for an object of exactly
that type. For any other object Wasmtime calls its runtime function `is_subtype`, which looks the pair up in a table:

| Nanoseconds                    | Wasmtime | Wasmtime with the check in place | V8  |
| ------------------------------ | -------- | -------------------------------- | --- |
| Test for an open type          | 8.9      | 1.5                              | 0.5 |
| Test and cast of the same type | 17.3     | 3.0                              | 0.6 |
| Test for a final type          | 0.9      | 0.8                              | 0.3 |

With the check in place (a private change of Wasmtime) the parse takes 155 ms and the walk 110 ms: about two thirds of
the distance to V8. V8's optimization at run time is not the cause: without inlining and speculation V8 is 10 to 20 %
slower. The linear backend has no such checks and takes 1.0 to 1.4 times V8's time.

## Implementation Plan

- New module `src/emit/exact-type-tests.ts`, `askExactTypes(binary)`: each open struct type that has objects gets an
  added final subtype with the same fields, and `struct.new` makes an object of that one. A test or cast for an open type
  becomes tests for the final types below it: the one made in the most places at the site, the others in an added
  function. Only a family of more than 16 types keeps the general test behind them.
- It runs in `optimizeBinaryAsync` behind Binaryen's rounds and before the branch hints. Ahead of Binaryen the gain is
  lost, because the larger functions are copied less often.
- Only for `target: "wasi"`: V8 asks general questions quickly, and gets slower. Not for a compact build, not beside a
  source map, and not for a module that takes or gives objects or fills a table by expressions.
- Reuse: `codeImmediates` finds the instructions, `canRewriteCode` says which sections allow it.
  `src/emit/type-section.ts` becomes the one reader of a type section, and `cold-arm-types.ts` drops its own.

### Acceptance

- The same answers for each type, for null, and a trap for a failed cast.
- The time in Wasmtime falls for Acorn, and other targets keep their bytes.
- Code quality: one reader of type sections, one place that writes the tests.

## Result

2026-12-27, stock Wasmtime 52.0.1, milliseconds a round, before and after in the same series. The machine scatters by
about 10 %.

| Program                        | Before | After |
| ------------------------------ | ------ | ----- |
| Acorn, bundled: parse          | 292    | 209   |
| Acorn, bundled: walk           | 244    | 169   |
| Acorn, as a module: parse, min | 50     | 50    |

- 15 small programs give the same output. Those with collections, trees, closures, JSON and text take 27 to 39 % less
  time, the others stay within the scatter.
- Cost: 11 to 15 KB for a small program (7 %), 90 KB for Acorn (3 to 5 %), and 0.1 to 0.2 s of build time for Acorn.
- V8 takes 5 to 35 % longer for the same file. A program for V8 is built with `target: "standalone"`.

Open: a general test for a wide family, and the test and the cast of the same object one after the other, which
Wasmtime does not join.
