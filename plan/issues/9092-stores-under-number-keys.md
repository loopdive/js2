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
| Which operators answer a Number, taken out of the proof of number parameters (#8886) | new `src/ir/analysis/number-operations.ts` |
| Which keys are Numbers by the names a program binds: literals, such operations, and names of its own scopes that only ever take those. Not a `var`, a loop's variable, a BigInt (past the safe integers it names a property) or a global (`undefined`) | new `src/ir/realm/number-names.ts` |
| A store under such a key does not count | `realmMemberFacts` in `src/ir/realm/realm-member-writes.ts` |

Reused: `NameBinding`, `everyYieldedValue`, `resolvesToNonGlobalBinding`, `leastFixpointOfQuestions`. `key-values.ts` cannot
answer it: its domain leaves `undefined` out on purpose.

**Acceptance:** the program above calls `Math.min` directly; a store that may make the property still counts.

## Result

A small LZ77-like program that fills its input from a text, 2026-12-24, same machine, best of 12 runs: WasmGC 83 ms before,
22 ms after; linear memory 166 ms before, 23 ms after.

## Checks

- `tests/issue-9092-number-keys.test.ts`: each program that may make the property runs with a stored name that replaces
  `Math.trunc`; the five others keep `Math.trunc` direct, which they do not on the base. Three guards broken on purpose
  (globals, `var`, BigInt) each fail tests.
- 805 programs of the byte-identity corpus: no difference from the base.
- The tests of the files that ask the same analyses.

## Review

One review by an agent with fresh context, verdict NO on correctness and quality. Fixed, each with a test: a name such as
`undefined` that some other function binds to a number, and a BigInt key, both of which gave a wrong answer; the operator
rule that was written a second time; tests that ran programs in which `Math` could not become direct. The fixes had no
second review.
