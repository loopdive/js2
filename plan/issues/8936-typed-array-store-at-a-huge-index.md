---
id: 8936
title: "A typed array accessed at an index above 15 digits traps"
status: ready
created: 2026-12-24
updated: 2026-12-24
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bug
area: runtime
language_feature: typed-arrays
goal: core-semantics
sprint: current
related: [8891]
---

# #8936 — a typed array accessed at an index above 15 digits traps

## Problem

Found on 2026-12-24 by comparing random programs with Node (main `93444e9a1`). On the Prepared path, on WasmGC and linear memory:

```js
const t = new Float64Array(4);
t[4294967296 * 9007199254740991] = 1; // Node: ignored; js2: trap "unreachable"
t[1e20] = 1; // the same

function f(a) {
  const u = new Int32Array(4);
  return u[a];
}
f(1e20); // Node: undefined; js2: trap
```

Reading from a typed array in a module variable gives `undefined`, as it should. Ordinary arrays are right in both directions.

## Cause

`undecidedKey: abort("typed-array-numeric-key-of-more-than-15-digits")` in
`src/backend/wasmgc/resources/native-realm-buffers.ts` is a deliberate run-time abort for a key whose text the routine cannot
decide. #8891 mentions it. A key that is a number needs no text: no number from 2^53 on is an index of a typed array.

## Implementation Plan

- Decide a key that arrives as a number by its value: not an integer, `-0`, negative, or at least the length means no element,
  so a store does nothing after converting the value and a read gives `undefined`.
- Keep the abort for string keys only.

## Acceptance criteria

1. Reads and stores at 1e16, 2^53, 1e20, 3.8e25, `Infinity`, `NaN`, `-0` and 0.5 leave the array and its keys as in Node, and
   the conversion of the stored value still runs.
2. An ordinary store in a loop keeps its instructions.

## Findings (2026-12-24)

- `t[1e20]` is right: its text has one significant digit. The abort needs a number of 16 or 17 significant digits, so `u[0.1 + 0.2]`
  meets it too.
- The member access turns a key that is no array index into text before the realm sees it (`toPropertyKey`), so the realm routine
  cannot tell a number's text from any other. Either the access asks for the number first, on a path that ordinary
  objects share, or the routine compares the key with ToString(ToNumber(key)). The second one needs a correctly rounded
  text-to-number conversion for 17 digits, which is being worked on for Temporal. It is the smaller change once that is on main.
- A text of more than 17 significant digits is never canonical, so it is an ordinary key.
