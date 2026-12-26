---
id: 8999
title: "JSON.stringify of an object with a declared type prints null"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-24
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: json
goal: core-semantics
related: [8916, 8937, 7529, 7940]
origin: "Small programs compared with Node, 2026-12-24"
---

# #8999 — JSON.stringify of an object with a declared type prints null

## Problem

```ts
interface Item { id: number; name: string }
const it: Item = { id: 5, name: "x" };
console.log(JSON.stringify(it)); // node: {"id":5,"name":"x"}   ours: null
```

Measured on main `5d460360d`, 2026-12-24, against Node 22. Nothing warns.

| Program | Node | `standalone` and `wasi`, ordinary path | Prepared path |
| --- | --- | --- | --- |
| the one above | `{"id":5,"name":"x"}` | `null` | refused: `module binding it has no exact typed storage` |
| the same inside a function | `{"id":5,"name":"x"}` | `null` | compiles, then traps `unreachable` |
| `const items: Item[] = []; items.push({ id: 5, name: "x" })`, then the array | `[{"id":5,"name":"x"}]` | `[null]` | refused, same message |
| `type P = { x: number }`, passed as `(p: P)` | `{"x":1}` | `null` | refused, same message |
| `const p: P = …; JSON.stringify({ p })` | `{"p":{…}}` | `{}` | refused, same message |
| `class C { x = 3 }`, `JSON.stringify(new C())` | `{"x":3}` | right | not measured |
| the first program without the annotation | right | right | right |

#8916 is the other direction, reading parsed JSON through a declared type. Here nothing is parsed.

## Cause

Not traced. The annotation is what breaks it: a literal without it and a class instance are both right. So the native serializer
(`src/codegen/json-codec-native.ts`) most likely has no arm for the record type an interface or type alias gets, and ends in
its `null` answer.

## Implementation Plan

1. Trace the value into the serializer and confirm which arm answers `null`.
2. Let the record types of interfaces and type aliases use the arm that class instances already use. Do not add a second one.
3. An object that reaches the end of the ladder must not become `null`: refuse it at compile time.
4. Prepared path: the function-local form must work or be refused by name. A compile that succeeds and then traps is wrong.

## Acceptance criteria

1. Every row answers as Node does on `standalone` and `wasi`, with a root test that fails on main.
2. The function-local form no longer traps on the Prepared path.
3. Quality: one arm for all record types, no new predicate per type kind.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/8999.ts` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-2.test.ts`).
