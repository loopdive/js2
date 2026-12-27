---
id: 7939
title: "WASI/standalone: `JSON.parse(s).a.b` throws TypeError when the member chain starts on the call; the same access through a local works"
status: done
completed: 2026-12-25
sprint: Backlog
created: 2026-12-09
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: json
goal: correctness
parent: 7936
---

# #7939 — chained access on a `JSON.parse(...)` call result throws

## Reproduction (main `a9df2da8`, 2026-12-09, `--target wasi`, run with `node:wasi`)

```ts
try {
  const y = JSON.parse(`{"a":{"b":2}}`).a.b;
  const s: string = String(y); console.log(s);
} catch (e) { console.log(String(e)); }
// wasi:  TypeError: Cannot access property on null or undefined at 1:17
// node:  2
```

| Source | wasi | node |
|---|---|---|
| `JSON.parse('{"a":1}').a` | `1` | `1` |
| `JSON.parse('{"a":{"b":2}}').a.b` | TypeError | `2` |
| `JSON.parse('{"a":[5]}').a[0]` | TypeError | `5` |
| `const v: any = JSON.parse(...); v.a.b` | `2` | `2` |
| `const v: any = {a:{b:2}}; v.a.b` | `2` | `2` |

So the second hop fails only when the chain's base is the call expression
itself. Without the `try`, the exception escapes `_start` unrendered (see
#7941). A user who writes the natural one-liner gets a crash.

## Likely cause (to verify)

The first `.a` on the call result is typed by the checker as `any` and goes
through a path that returns a value the next property read treats as
null/undefined (probably a boxed/externref result read without unboxing, or a
result kept in a different carrier than the `any` local path). Compare the
WAT of `JSON.parse(s).a.b` and `const v: any = JSON.parse(s); v.a.b`.

## Implementation Plan

1. Reduce with `--target standalone` and `--target wasi`; check whether the IR
   or the legacy path claims the function (`compile-explain`).
2. Fix in the IR lowering of member access on a call result (or the shared
   runtime helper), not with a special case for `JSON.parse`: any call
   returning `any` followed by two member hops should take the same path as a
   local.
3. Add a root test covering the five rows of the table on standalone/wasi.

## Acceptance criteria

- All rows of the table match node on `--target wasi` and `--target standalone`.
- No test262 regression on the current edition.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/7939.ts` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-2.test.ts`).
