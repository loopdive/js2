---
id: 8763
title: "`using` never disposes of its value on the Prepared path"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: statements
es_edition: ES2026
goal: correctness
related: [3231]
origin: "Found by the author of #8666 while listing code that surely completes normally"
---

# #8763 — `using` never disposes of its value on the Prepared path

## Problem

On main 83115f319d (2026-12-23), target `standalone`, `wholeProgram: prepared-program-required`, `using c = v` compiles as
`const c = v`. Nothing is disposed of, and nothing says so:

| Program, `o` is `{ n: 0, [Symbol.dispose]() { this.n++; } }` | JavaScript | js2 |
| --- | ---: | ---: |
| `{ using c = o; } return o.n;` | 1 | 0 |
| `try { using c = o; throw 1; } catch (e) {} return o.n;` | 1 | 0 |
| `for (let i = 0; i < 3; i++) { using c = o; } return o.n;` | 3 | 0 |
| `for (using c of [o, o]) {} return o.n;` | 2 | 0 |
| `using c = 5;` | TypeError | no error |
| `using c = {};` | TypeError | no error |
| `using c = null;` | no error | no error |

A function that ends with an open `using` is refused at present.

## Implementation Plan

1. **At once:** refuse a program with `using` or `await using` in the selection, by name. A refusal is honest, a wrong answer is not.
   `ts.NodeFlags.Using` is asked for in five places of `src/ir` already; one predicate should serve them.
2. **Then the statement:** the block becomes a `try` with a `finally`, as in the specification (DisposeResources):
   - `null` and `undefined` are skipped, everything else must have a callable `Symbol.dispose`, read once at the declaration.
   - The values are disposed of in reverse order, also when the block throws, returns, breaks or continues.
   - An error while disposing after another error becomes a `SuppressedError`.
   - `for (using x of …)` disposes at the end of each round.
3. `await using` follows with the async states.

The native `DisposableStack` (PRs 8561 and 8642) needs the same steps, so they should be one module.

### Acceptance

- The rows above answer as JavaScript does on both backends.
- `language/statements/using/` of test262 on the Prepared path: no wrong answer, and a number before and after.
- No module changes that has no `using`.

## Result

`using` disposes of its value since #8591 (`tests/issue-8591.test.ts`), `await using` since #8973
(`tests/issue-8973-prepared-await-using.test.ts`).
