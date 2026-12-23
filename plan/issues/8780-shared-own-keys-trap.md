---
id: 8780
title: "IR path: one shared function for a proxy's own keys, instead of a copy at every call site"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 7354
depends_on: [8676]
related: [8171]
---

# IR path: one shared function for a proxy's own keys

## Problem

Every call site of `Object.keys`, `Reflect.ownKeys` and `Object.getOwnPropertyDescriptors` holds its own copy of the
`ownKeys` trap and its checks. In a program with a `Proxy`, each further site adds (Session O, 2026-12-23, #8676's
head `a0d7f51424` against its base `7cc7cf9d9e`):

| Call | Base | With the trap |
|---|---|---|
| `Object.keys(p)` | 1,680 bytes | 4,540 |
| `Reflect.ownKeys(p)` | 4,410 | 6,620 |
| `Object.getOwnPropertyDescriptors(p)` | 2,870 | 7,130 |

## Implementation Plan

#8541 (PR 8542, not on main yet; this issue waits for it) makes one shared function per object operation (`src/ir/objects/shared-functions.ts`), for reading, testing, writing
and deleting a property. [[OwnPropertyKeys]] becomes one more entry of that table, with its body in
`src/ir/program/dynamic-proxy-own-keys.ts`. The three call sites call it.

- **Correctness:** `tests/issue-8676-prepared-proxy-own-keys.test.ts` unchanged.
- **Size:** a further call site costs about what it costs on the base.
- **Quality:** the walk of the trap has one user, the shared function.
