---
id: 9092
title: "IR: `SRC[i] = text.charCodeAt(i)` sends every Math call of the program through the generic lookup"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8968]
assignee: "ttraenkler/claude-glorp"
origin: "Regression of #8968 found on 2026-12-24 by the work on linear memory loops: an LZ77 benchmark became about 1.5x slower"
---

# #9092 — A store under a number is no store under `undefined`

## Problem

```js
for (let i = 0; i < n; i++) SRC[i] = text.charCodeAt(i);
const prev = HEAD[h]; … SRC[prev + l] …; Math.min(a, b);
```

Since #8968 the proof that `Math` is the built-in also reads the elements of typed arrays, which may be missing: then the
read finds the property `undefined`, if a store made one. Every store under a key the source does not spell counted, so
`charCodeAt(i)`, any value to that proof, might be the name of a function that replaces `Math.min`.

## Implementation Plan

| Step | Where |
|---|---|
| Which keys are numbers by the names a program binds: arithmetic, literals, and names that only ever take those; a `var`, a loop's variable, or a name that anything else is bound to may not be | new `src/ir/realm/number-names.ts` |
| A store under such a key does not count | `realmMemberFacts` in `src/ir/realm/realm-member-writes.ts` |

Reused: `NameBinding`, `someYieldedValue`, `yieldsOperandOrSum`, the operator predicates, `leastFixpointOfQuestions`.
`key-values.ts` cannot answer it: its domain leaves `undefined` out on purpose.

**Acceptance:** the program above calls `Math.min` directly; a store that may make the property still counts.

## Result

A small LZ77-like program that fills its input from a text, 2026-12-24, same machine, best of 12 runs: WasmGC 83 ms before,
22 ms after; linear memory 166 ms before, 23 ms after.
