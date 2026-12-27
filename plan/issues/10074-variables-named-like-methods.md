---
id: 10074
title: "IR: a variable named like a method does not hold the method"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: builtins
es_edition: multi
goal: performance
related: [7580, 8588, 8686, 10052]
assignee: "ttraenkler/faster-equivalents"
origin: "Project lead, 2026-12-27: transform code into something that does the same more efficiently"
---

# #10074 — A variable named like a method

## Problem

`const keys = new Int32Array(8)` made a program hold `Array.prototype.keys` and all that it needs. The survey of what a
program may reach of the realm (`source-plain-objects.ts`) goes by names, and took every identifier for one that may be
the key of a member. Raw size on linear memory of a program of three lines, 2026-12-27, main `c81924d3a`, by the name of
its one local variable:

| name | bytes |
| --- | --- |
| `total`, `next`, `get`, `value` | 1,489 |
| `keys`, `values`, `entries` | 45,645 to 45,677 |
| `set` | 56,423 |
| `at`, `map`, `filter`, `fill`, `sort`, `push`, `from`, `find`, `slice` | 60,607 to 67,579 |

## Implementation Plan

- **Structure.** `objects/variable-names.ts` answers whether an identifier only names a variable (`namesOnlyVariable`).
  The survey asks it once, before both of its name surveys. The scope comes from `resolvesBelowGlobal` (`ast-scope.ts`),
  which never takes a global for a local; it now also sees that a parameter's default can read another parameter.
- **Where a variable's name is a key after all**, it counts as before: `{ keys }` in a literal or a pattern, an exported
  variable (a key of the namespace object), a script's `var` (a property of the global object), any name in the body of
  a `with`, a name nothing declares, imports and exports, and a name that a function or class gets
  (`const at = () => 1`, whose `at.name` may be a computed key).
- `methodValueSurvey` treated the names of function declarations and expressions apart. The names that arrows and
  assigned functions get are of the same kind, so `namesFunction` answers for all.
- **Duplicates that go.** `namesFunction` moves to `shared/named-evaluation.ts` and replaces the narrower copy in
  `repeated-variables.ts`; `namesVariable` in `shared/binding-writes.ts` replaces three spellings of one condition.
- **Acceptance.** Twelve names in six uses give the same size as another name; each place where the name is a key
  still answers as Node does; no program gets slower.

## Result

2026-12-27, 198 larger programs built with main and with the change, both backends, after `wasm-opt -O3`: 13 programs
change, all become smaller and none slower (time against main 0.95 to 1.01). In bytes:

| program | linear before | after | WasmGC before | after |
| --- | --- | --- | --- | --- |
| elevator-bank | 36,314 | 1,383 | 859 | 824 |
| print-farm | 37,131 | 2,187 | 36,682 | 36,647 |
| bytecode-dominance-frontier | 36,593 | 2,217 | 3,674 | 3,639 |
| journal-checkpoint-replay | 36,419 | 1,880 | 63,345 | 986 |
| robust-slope-calibration | 24,621 | 3,319 | 4,040 | 4,005 |
| binomial-american-option | 23,869 | 2,564 | 3,449 | 3,414 |
| triangle-downsample | 23,005 | 1,707 | 3,219 | 3,184 |
| snapshot-merge | 22,991 | 1,503 | 19,339 | 19,304 |
| catalog-heavy-hitters | 22,973 | 1,661 | 1,040 | 1,005 |
| dpll | 22,246 | 4,014 | 3,418 | 3,383 |
| wayfinding-label-placement | 20,030 | 1,841 | 14,217 | 14,182 |
| deficit-round-robin | 19,992 | 1,769 | 7,461 | 7,426 |
| radix-sort (general objects until #10052) | 120,317 | 104,834 | 84,370 | 73,686 |

## Left out

An object's own member of such a name (`{ keys: 1 }`, `o.keys`), which needs the type of the object.

A computed key that the compiler does not follow, such as `const at = "a" + "t"; list[at](1)`, worked by the accident
that the variable had the method's name. It now stops the program, as it does under any other name.
