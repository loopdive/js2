---
id: 10737
title: "Every call of a Map's or a Set's method searches for the method"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [7933, 8624, 10562]
---

# Calls of a collection's methods without a search

## Problem

`map.has(key)` first looks `has` up among the Map's own properties and then in `Map.prototype`, two searches of a hash
table, before the call. The small interpreter of the comparison with Rust and Bun keeps its scopes in Maps, and in a
profile of its native build these searches are the largest single function (measured 2026-12-31 on 5d87f1bde9).

## Implementation Plan

- `src/ir/program/direct-collection-calls.ts`, beside `direct-string-calls.ts`: where the program can give no object a
  method of that name (`memberIsRealms`) and changes no prototype, the brand of the receiver decides which function the
  read finds. Any other receiver takes the read as before.
- Only the read of the callee changes. The call keeps its test of the function and of the receiver, so there is no second
  copy of an algorithm at a call.
- `directMethodCalls` stays the one place that finds such calls.
- Acceptance: the programs of the test print what Node prints on both backends; `check:speed` no slower.
- Quality: no list of methods besides `KEYED_COLLECTIONS`.
