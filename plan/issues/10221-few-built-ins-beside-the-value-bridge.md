---
id: 10221
title: "Programs that export functions with strings or arrays hold only the built-ins they reach"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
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

- `src/ir/realm/asked-keys.ts` (was `unspelled-keys.ts`): `askedKeys` says whether the program's own text spells every key
  it asks objects for ("spelled") or, on a page, builds some ("any"). `in` counts, too, and so
  does what walks all own keys of a value (`Object.freeze(x)`, `Object.getOwnPropertyNames(x)`).
- The answer goes into the prepared program next to `wholeRuntime` (`PreparedIrProgram.askedKeys`).
- "spelled": a key that is the text of a number names no method (`isNumberKey` in
  `native-object-access-requirements.ts`).
- "any": the families hold their methods as for a computed key, and constructors all of their functions (`ANY_KEY` in
  `native-realm-requirements.ts`).
- `foldsBuiltinMember` folds in the compiler's files without asking for the program's keys.
- Beside exports a program that builds keys is planned as before: the element's number still counts as an unknown key.

Following the names that callers pass for a parameter (Thomas, 2026-12-27) is a step of its own.

## Result

Bytes with `-O3`, 2026-12-27, before (branch of #10220 on main 7a5438c44) and after:

| Program | WasmGC | Linear memory |
| --- | --- | --- |
| function from string to string | 129,538 to 116,454 | 208,326 to 167,238 |
| function from number list to string list | 137,661 to 125,020 | 214,956 to 175,414 |
| page of three lines | 206,984, same bytes | 270,979, same bytes |
| calendar | 338,056, same bytes | 432,073, same bytes |

It also repairs rare cases that #10220 broke on pages: `Number[key]` and `key in Object` with a key built at run time, and
walks over a built-in prototype such as `Object.getOwnPropertyNames(Object.getPrototypeOf(x))`. Without a page they fail as they did before both changes.
