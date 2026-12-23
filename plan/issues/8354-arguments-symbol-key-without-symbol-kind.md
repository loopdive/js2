---
id: 8354
title: "An arguments object's Symbol.iterator key in a program that does not admit Symbols"
status: ready
created: 2026-12-21
updated: 2026-12-21
priority: medium
horizon: s
feasibility: medium
task_type: bug
area: ir
language_feature: arguments-object
goal: ir-full-coverage
sprint: current
related: [8334, 7934]
---

# An arguments object's Symbol.iterator key in a program that does not admit Symbols

Found by the review of #8334. On the Prepared path an arguments object owns the key `Symbol.iterator`, also in a
program that names no Symbol. Such a program does not admit the Symbol kind (`admittedKinds`,
`src/ir/program/dynamic-value-kinds.ts`), so no kind chain has an arm for that key. The first operation that handles
the key as a value traps in `__to_primitive_object_string`, without a named abort.

Reproduced on 2026-12-21 (branch of #8334 with origin/main merged), `tests/helpers/prepared-node-agreement.ts`:

- `function f(){var k = Reflect.ownKeys(arguments); return typeof k[k.length-1];} f(5,6)` throws; expected `symbol`.
  No spread or rest is involved, so main has it too.
- `function f(){var o={...arguments}; return typeof o[0];} f(5,6)` and `var {0:a,...o}=arguments` trap the same way:
  CopyDataProperties passes each listed key to `Object.getOwnPropertyDescriptor`'s helper.
- Each of them answers as Node does once the program also holds `Symbol.iterator`
  (`tests/issue-8334-copy-data-properties.test.ts`, "an arguments object is a source in a program that holds Symbol").

## Implementation Plan

The cause is the program-wide kind admission, not the copy. Two candidate fixes, to be measured before one is chosen:

1. Admission: a program that materialises an arguments object (`argumentsObjects`, `source-plain-objects.ts`) and
   lists own keys (`Reflect.ownKeys`, a spread, an object rest, `Object.getOwnPropertySymbols`) admits the Symbol
   kind. Measure the size change on programs that only use `arguments[i]`, which must not grow.
2. Key list: nothing else. Hiding the key from the list would be wrong (`Reflect.ownKeys(arguments)` has it).

Acceptance: the three programs above agree with Node; no size change for a program that reads `arguments` by index
only; one predicate for "lists own keys", shared with the Array-family rule that `copiesDataProperties` and
`ownKeyListOf` already feed.
