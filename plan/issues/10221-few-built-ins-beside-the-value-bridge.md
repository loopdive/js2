---
id: 10221
title: "Programs that export functions with strings or arrays hold only the built-ins they reach"
status: ready
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [10220, 8932, 7561]
---

# #10221 — Fewer built-ins beside the value bridge

## Problem

`Object.hasOwn(a, i)` in the value bridge (`src/value-bridge-handles.ts`, `array_at`) has a key that is not known, so
`pinDataMethods` holds every method of each prototype in the program. A trial that didn't count keys that are the text
of a number (2026-12-27, main b33385ba7, `-O3`) took a function from string to string from 126,661 to 113,577 bytes on
WasmGC and from 208,189 to 166,843 on linear memory.

The trial broke programs that look up `object[key]` with a key they don't spell: they relied on those methods. #10220
met the same for page programs and answers it in `foldsBuiltinMember`, because a call that isn't folded holds them all.
That is a hidden dependency.

## Implementation Plan

- (Thomas, 2026-12-27) Follow the names that callers pass: a key that is a parameter has the texts of all calls of its
  function, where all are in sight (`src/ir/functions/calls-in-sight.ts` answers that for numbers). A use then lists its
  keys, and `pinDataMethods` holds the methods with those names. That helps a program's own functions too.
- Carry the answer of `asksUnspelledKey` (`src/ir/realm/unspelled-keys.ts`) into the prepared program, next to
  `wholeRuntime`, and ask it in `native-realm-requirements.ts`.
- A use says when its key is the text of a number. `pinDataMethods` doesn't count it unless the program asks for a key
  that it doesn't spell.
- `foldsBuiltinMember` then folds in the compiler's files without that question.
- Acceptance: the sizes of the trial; the cases of `tests/issue-10220-few-built-ins.test.ts` also through exports; no
  program without a page or bridge grows.
- Code quality: the dependency on calls that aren't folded is gone.
