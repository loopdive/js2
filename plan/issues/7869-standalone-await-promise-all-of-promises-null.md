---
id: 7869
title: "standalone/gc: `await Promise.all([p, q])` of promise elements yields null (likely the #6996 settled-await elision)"
status: ready
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: compiler
language_feature: async-await, promise-combinators
goal: standalone-gap
related: [6996, 5367, 7862]
---

# #7869 — `await Promise.all([...promises])` loses its value

## Problem

Measured 2026-12-06 on main `a4ad900ac` plus #7862's branch, with a `.tmp` probe on `--target standalone` (deno
platform, drained with `__drain_one_microtask`):

| source | Node | standalone |
| --- | --- | --- |
| `const r: any = await Promise.all([Promise.resolve(1), Promise.resolve(2)]); r` | array | `null` |
| `const r = await Promise.all([Promise.resolve(1), Promise.resolve(2)]); r.length` | `2` | traps: null dereference |
| `const r = await Promise.all([1, 2]); r.length` (non-promise elements) | `2` | `2` |
| `Promise.all([Promise.resolve(1)]).then(v => v.length)` | `1` | `1` |
| `await Promise.all([7, 8].map(async fn))` | `[7,8]` | `null` |

The gc target shows the same values. There, `tests/issue-5367-await-promise-all-inline.test.ts` rows p2–p5 and p7 fail
on them, now that #7862 lets the file compile.

## Hypothesis to verify first

**Same mechanism as #6996.**
- `asyncFnNeedsDrive` (`src/codegen/async-frame.ts`) treats a statically "settled" await as elidable and runs the
  continuation synchronously.
- If it classifies `Promise.all([...])` as settled, the continuation reads the combinator's result before its element
  reactions have run.
- That fits the table: `null` when the elements are promises, and the right value when every element is a plain value
  (resolved in the same turn) or under `.then`.

The ordering control in the 5367 file (`await a; await b` gives `s7|e7|s8`) is #6996's documented symptom.

## Implementation Plan

1. **Confirm or reject the hypothesis.** On a #6996 fix branch, or by forcing a real suspension for this await, check
   that the first row above yields an array.
   - **If confirmed:** fold the repro rows into #6996's tests and close this issue as covered by #6996.
   - **If not:** trace the combinator result slot (`async-scheduler.ts`, the `Promise.all` resolve-element path). The
     `.then` path works, so the difference is in how the awaiting frame reads a settled combinator.
2. **Tests,** on standalone and gc:
   - the five rows above;
   - `tests/issue-5367-await-promise-all-inline.test.ts` green, except rows that belong to #6996 alone.
