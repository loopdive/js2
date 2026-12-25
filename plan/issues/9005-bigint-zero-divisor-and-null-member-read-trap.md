---
id: 9005
title: "Dividing a BigInt by zero and reading a member of a missing value stop the program instead of throwing"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-24
updated: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: bigint, exceptions
goal: core-semantics
related: [6656, 8377, 3680, 8937]
origin: "Small programs compared with Node, 2026-12-24"
---

# #9005 — Dividing a BigInt by zero and reading a member of a missing value stop the program instead of throwing

## Problem

A Wasm trap cannot be caught, so `try`/`catch` does not help and the user gets no error message.

```js
try { const z = 0n; console.log(String(1n / z)); } catch (e) { console.log(e.name); }
```

```ts
function f(s?: string): number { return s!.length; }
try { console.log(String(f())); } catch (e: any) { console.log(e.name); }
```

| Program | Node | `standalone` and `wasi`, ordinary path | Prepared path |
| --- | --- | --- | --- |
| `1n / 0n` | RangeError | trap "divide by zero" | right |
| `5n % 0n` | RangeError | trap "remainder by zero" | right |
| `s!.length` where `s` is missing | TypeError | trap "dereferencing a null pointer" | refused: optional parameters |

Measured on main `5d460360d`, 2026-12-24, against Node 22.

## Implementation Plan

1. **BigInt:** test the divisor before `i64.div_s` and `i64.rem_s`, and throw the RangeError with the helper that other range
   errors use. A constant divisor other than zero needs no test.
2. **Missing value:** a member read behind `!` on a type that includes `undefined` or `null` gets the same check and TypeError
   as a read without `!`. The assertion says nothing about run time.
3. Measure the second one on typed benchmarks; the check is needed only where the declared type before the `!` allows a missing
   value.

## Acceptance criteria

1. All three rows print the name of the error on `standalone` and `wasi`, with a root test that fails on main.
2. Programs without BigInt division and without `!` keep their bytes.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/9005.js` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-4.test.ts`).
