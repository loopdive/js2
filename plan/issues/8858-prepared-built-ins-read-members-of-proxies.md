---
id: 8858
title: "Prepared: a built-in that reads a member of a proxy ends at an unnamed trap"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: proxy
goal: ir-full-coverage
sprint: current
related: [8039, 8158, 8602, 8582]
---

# A built-in's own Get of a proxy

## Problem

A built-in that reads a property of a value the program gave it stops where that value is a proxy. Found by the review of
PR 8649; measured on main 14e99a97b8 (2026-12-23, Prepared path, standalone, WasmGC). Node answers each of them:

| Program | Node |
| --- | --- |
| `new Map([new Proxy(["a", 1], {})]).get("a")` | `1` |
| `Object.keys(Object.fromEntries([new Proxy(["b", 2], {})]))` | `["b"]` |
| `new Set([2]).union(new Proxy({ size: 1, has() { return true; }, keys() { return [3].values(); } }, {}))` | `{2, 3}` |

Each is `RuntimeError: unreachable` inside `js.object.get`. No answer is wrong, but the trap has no abort site, so its
reason is not reported.

## Cause

These algorithms read with `getNamed` (`src/ir/program/dynamic-realm-calls.ts`), a [[Get]] of an ordinary object.
#8602 brought `getNamedOf` (`src/ir/program/dynamic-object-operations.ts`), which runs a proxy's `get` trap. Several
built-ins use it since, such as `bind`, the Promise functions and the array-likes; these three do not.

## Acceptance

- The three programs answer as Node does, and a `get` trap sees the keys in the order of the specification.
- Every other call of `getNamed` is on an object that can be no proxy (one the realm made), or uses `getNamedOf`.
- A program that does not name `Proxy` keeps its bytes.
