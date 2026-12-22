---
id: 8433
title: "Prepared IR path: a top-level let or const whose value the checker cannot type"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [5289, 7831, 7354]
---

# #8433 — `let i = g().drop(0); i = g().drop(1);` at the top level

## Problem

The second line is a compile error on the Prepared path: "a dynamic value flows into any without a conversion". So is
`function f() { return i; }`: "function f returns any, which has no Prepared result contract". TypeScript's lib does not
know `drop` on a generator, so `i` gets the checker's error type. It prints as `any` but is another type object than
`checker.getAnyType()`, with which the provenance compares. The binding's storage is the dynamic one all the same
(`isModuleDynamicStorageType` asks the type's flags, #5289).

`let u; function f(r) { u = r; } f(3);` aborts with the same message, while `var u` runs: a `let` without an initializer,
or with `null`, has the checker's evolving type, a third `any` object.

In the official run on `16b7a835aa` (2026-12-21), 82 files stop at the first message: 43 of ES2022, 20 of ES2025, 7 of
ES2015, 5 of ES2021, 3 of ES2023, 2 of ES2018, 1 each of ES2020 and ES2026.

## Implementation Plan

`src/ir/dynamic/source-dynamic-provenance.ts`, `bindingCarries`: a module-init `let` or `const` without an annotation
whose type has the `Any` flag (`inferredAny`: `any`, the error type or the evolving one) may hold the dynamic value. The flow rule and the function-result contract both ask
`carries`, so the one answer closes both gaps.

**Not in the flow rule.** Testing the flag at the comparison there also accepts `let i: Missing = …`, whose annotation
names no type: it has the error type too, and refusing it is right.

**The other identity comparisons stay.** `checkerAny`, `annotatedAny` and `irOwnedScriptVarHome` judge an annotation, for
which the error type is not `any`. `sourceDynamicResult` falls back to `carries` where the result is unannotated.

**Code quality.** One predicate beside the binding question it belongs to; no change at the two callers.

## Acceptance criteria

- Such a binding agrees with node when it is reassigned, read in a function and returned; a `let` without an initializer
  when a function, a callback or a `catch` stores into it.
- A TypeScript binding annotated with an undeclared type stays refused.
- No pass lost on at least 300 passing files over several editions.

## Result

2026-12-22, main `a51e8bc45d`, `prepared-census.mts --harness real`:

| Files | Before | After |
|---|---|---|
| The 82 files and 6 more from the async work (#8401) | 0 pass, 87 compile errors, 1 fail | 10 pass, 78 at their next cause |
| 13 programs that store into a `let` without a value | 0 as in node | 13 as in node |
| 514 passing files over all editions, 89 of them skipped by the census | 425 pass | 425 pass, 0 lost |

43 of the 78 stop at dynamic `Function(…)`, 23 at a call of a built-in the realm cannot make. In a scratch copy with the open pull requests
those files wait for, 18 of the 46 ES2025 files that failed there with this and related messages pass.
