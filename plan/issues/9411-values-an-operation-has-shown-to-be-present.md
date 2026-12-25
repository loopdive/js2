---
id: 9411
title: "What an operation on null or undefined throws for is not tested again behind it"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8948, 9045, 9115, 9151, 9410]
assignee: "ttraenkler/claude-octane"
---

# Values that an operation has shown to be present

## Problem

`this.constraintAt(i).execute()` gets null, undefined or an instance. For the first two the generic read runs and throws. Nothing in the
module said that it does not come back. So the code behind it still had a value of three kinds: each direct call made the dynamic
value of it again, asked whether that is undefined (a load and a branch) and cast it.

### Measured

deltablue with #9410, wasm-opt O4, minimum of CPU per run, `OrderedCollection.at` replaced by hand in the text of the module:

| `at` | µs |
| --- | --: |
| as compiled | 245 |
| traps where the element is no instance | 221 |
| gives undefined there | 248 |

The test itself is free. What costs is that the result may be undefined.

## Implementation Plan

1. `present-values.ts`: `throwIfNullish` tests, runs the operation that throws, and puts a `throw` behind it, which ends the path.
   It gives the value as one that is never null or undefined (`presentReference` in `sealed-values.ts`).
2. It replaces the four places that wrote this test: reads and writes in `sealed-members.ts`, arrays and their methods in
   `proven-array-sites.ts`, calls in `sealed-calls.ts`. The last two share `receiverOf`.

- **Correct because** the test is exactly "null or undefined", for which GetValue and PutValue throw a TypeError (§6.2.5.5, §6.2.5.6).
  The new reference is a value of its own: what is known of the old one is also read by code that the test does not cover.
- **Quality criterion:** the test is written once.

## Result (2026-12-25)

deltablue goes from 217 to 189 µs of CPU per run (minimum; median 339 to 245), measured as in #9410, which has the table of all six
benchmarks with both changes.

- One of the six tests fails without the change: it looks for the end of the path in the text of the module. The others compare with
  node where the value changes again, is caught, or is an array.
- Not built: `length` of a proven array still has a path for arrays that have become ordinary ones, and `at` and `size` of
  `OrderedCollection` wait for it. With a trap in place of that path in the text of the module, deltablue took 168 µs instead of 194.
- Tried without gain: the slow paths of `at` and `size` in functions of their own (281 against 283), and `br_on_cast` for the test
  and the cast.

## Review (2026-12-25, fresh context)

No wrong result found. Handwritten programs with branches, loops, `try`/`catch`/`finally`, optional chains, `switch`, compound stores,
generators, closures that change the variable, and arrays that become null agree with node, and so do the random programs of the review
of #9410. Nothing to change in the code: the test is written once, and each helper has a use.
