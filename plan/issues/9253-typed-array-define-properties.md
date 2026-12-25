---
id: 9253
title: "Prepared path: Object.defineProperties on a TypedArray, Object.freeze and seal of a view on a resizable buffer"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2022
goal: ir-full-coverage
sprint: current
related: [8692, 8902, 9082]
---

# #9253 — Object.defineProperties, freeze and seal of a TypedArray

## Problem

Two operations on a TypedArray stopped the program ("typed-array-internal-method-the-realm-does-not-model"):
`Object.defineProperties(typedArray, map)`, and `Object.freeze` or `Object.seal` of a view on a resizable buffer. They stop
`built-ins/Object/defineProperties/typedarray-backed-by-resizable-buffer.js` and
`built-ins/Object/freeze/typedarray-backed-by-resizable-buffer.js` (measured on main fb45a68f3e, 2026-12-25).

## Implementation Plan

- **`src/ir/program/dynamic-define-properties.ts`** (new) holds ObjectDefineProperties, which leaves
  `dynamic-object-statics.ts`. The realm's loop cannot define an element, whose value's conversion may call the program. For
  a TypedArray the IR reads every descriptor first (`describeProperties`, until now for a proxy of descriptors only), then
  runs the DefinePropertyOrThrow that `Object.defineProperty` runs, key by key.
- **Freeze and seal** ask [[PreventExtensions]] first (`preventExtensionsOf`), as `Object.preventExtensions` does: `false`,
  a TypedArray that is not of a fixed length, is the TypeError (§7.3.15 step 2).
- **Removed:** the realm's refusals of both. `isUncoercible` replaces a second predicate of the same meaning, and
  `byKernelObject` moves next to the other questions of own properties.

- **A target may be a function.** The brand test takes an ordinary object only, so `whereBranded` asks the kind first.
  `Object.preventExtensions` of a function in a program with a resizable buffer trapped for the same reason and works now.

Acceptance: both files pass; `tests/issue-9253-typed-array-define-properties.test.ts` answers as Node; the 805 programs of
`scripts/prepared-byte-identity.mts` keep their bytes. Code quality: one definition of an element, one reader of a map.

## Result

Both files pass (2026-12-25), and the 805 programs are byte-identical to main fb45a68f3e.
