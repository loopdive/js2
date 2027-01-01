---
id: 10813
title: "Comparing a text with itself saves seven registers first"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: runtime
goal: performance
related: [3673, 10168, 10789]
---

# The same text is equal after one question

## Problem

After #10789 a `switch` on texts compares one text at the end, by a call of `__str_equals`. In programs such as an
interpreter over a syntax tree (`switch (node.type)`) that text is mostly the very reference of the literal, and the
function asks for that first. But the native compiler saves seven registers on entry, before it asks, because the rest of
the function compares units: 17 % of the function's time in a loop over such a `switch`. And where the cases are single
characters, the length and the character have already decided, yet the text was compared once more.

## Implementation Plan

- `src/runtime/wasmgc/values/string-equality-body.ts`: `__str_equals` becomes the question for the reference and a call of
  `__str_equals_rest`, which holds everything else. It is small enough for each backend compiler to copy into its callers.
- `src/backend/wasmgc/resources/native-string-equality.ts`: reserves, fills and authenticates both. The option `lazy`,
  which every user in the compiler set to true, goes.
- `src/ir/control-flow/switch-on-texts.ts`: no comparison where a jump by the only character has found the case. That jump
  exists from three cases of one character on.

Acceptance: answers as Node for the same text, copies, joined texts, and single characters, on both backends; no loss in
V8, in Octane and Acorn. Quality criterion: no layer grows.

## Result

Native (clang 18, Linux x64), smallest of three or four runs in turn, 2027-01-01, against main with #10789:

| Program | Before | After |
| --- | --- | --- |
| Interpreter of the comparison with Rust | 5.90 ms | 5.47 ms |
| `switch` on ten single characters | 6.97 ns | 5.66 ns |
| `switch`, twelve cases, literals | 4.50 ns | 4.34 ns |
| the same, value of unknown type | 5.37 ns | 5.11 ns |
| the same, texts cut out of a source | 6.83 ns | 6.83 ns |
| Small parser | 1.56 ms | 1.57 ms |

In V8 (Node 25) the `switch` on characters takes 9.0 instead of 9.8 ns on WasmGC and 5.5 instead of 6.1 ns on linear
memory; the other programs differ by less than the runs among themselves. The speed guard shows no change in Octane and
Acorn.

**Tried and left out.**

- The question for the reference at the `switch` itself: as fast in the interpreter and 3.3 ns for literals, but 10 to
  20 % slower in V8, which copies the whole equality into the `switch` anyway.
- The lengths in the small function too: 5.68 instead of 5.43 ms in the interpreter.

**Review.** A reviewer with fresh context found no wrong answer. Fixed after it: the test that looks for the flattening
in `__str_equals`, the check that an altered `__str_equals_rest` is refused, a stale comment, an unrelated edit, and the
wording of this file.

**Tests.** Three tests of `issue-3518-native-string-equality` failed on main: they expected the equality to find an
alteration of what it depends on, which the audit of the whole layout reports since #7354. They ask that audit now.

**Left.** A text cut out of a source never is the reference of a literal, so it still costs the whole comparison.
