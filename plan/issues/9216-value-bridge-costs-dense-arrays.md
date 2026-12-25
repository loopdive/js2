---
id: 9216
title: "One export that takes any value makes array loops elsewhere in the program slow"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [8369, 8624, 8980]
---

# #9216 — One export that takes any value makes array loops elsewhere in the program slow

## Problem

```js
export function run() { /* pushes numbers into arrays and reads them */ }
export function same(x) { return x; }
```

Without `same`, the arrays in `run` are plain Wasm arrays of numbers. With it, every push and every read goes through the
dynamic object. The same for direct calls of string methods.

The cause: an export that is not number to number brings the value bridge (`value-bridge-handles.ts`), a JavaScript source that
joins the program. Its helpers read `v[k]` and store `o[k] = v` with any key, and `prototypesArePristine` takes that for code that
may change a built-in prototype. So nearly every library lost the proof.

## Measured before (2026-12-25, a million rounds, fastest of 15, WasmGC, `ir: true`)

| Program | Exports numbers only | One more export takes any value | With the fix |
|---|---|---|---|
| `push` and read, arrays of 100 (41d010ca3) | 2.4 ms | 62.0 ms | 2.6 ms |

The machine was under load; the factor of about ten or more showed in every one of three runs.

The same series answered another question: does a flag at run time ("nobody has changed a built-in prototype") pay off where the
proof fails? For string methods the proof itself gains only 1.2 to 1.4 times over today's path without it, and a flag can gain no
more. So no flag. Arrays need the proof at compile time, because it decides how they are stored.

## Implementation Plan

- `prototypesArePristine` leaves the bridge's two files out. That is sound: the bridge reads the own keys of a value and a few members
  that lead to no prototype (`length`, `message`), and it stores only in objects it has just made. A prototype that the program itself hands out is still seen,
  in the program's own source.
- `memberIsRealms` keeps counting the bridge: an object from JavaScript may have a member of any name.
- Reuse: "is this a file of the bridge" moves from `ir-option/compile.ts` to `value-bridge-abi.ts`, one question for both. A file of
  the user with such a name is refused, as such names in the text already are.
- Quality: no second list of the bridge's helpers, no flag passed through the proofs.

## Not part of this

An object with an own key `__proto__` (from `JSON.parse`) throws when it is passed in, before and after this change.

## Result

As planned. A review with fresh context ran 22 programs against Node and found no wrong answer; it found two tests that would
pass without the proof, which are stricter now. Tests: `tests/issue-9216-bridge-keeps-prototypes.test.ts`.
