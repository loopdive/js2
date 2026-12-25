---
id: 9304
title: "Built-ins read as members of the global object: `globalThis.Map`"
status: done
assignee: ttraenkler/cross-realm
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: globalThis
goal: ir-full-coverage
sprint: current
parent: 8781
related: [8679, 8781, 9132, 9218, 9233]
---

# Built-ins read as members of the global object

## Problem

On the Prepared path a Script that reads a built-in's value off the global object, `new globalThis.Map()` or
`globalThis.Math.max(1, 2)`, stops at `unmodelled:%GlobalObject%`. The realm stores a built-in there only for a name that
stands beside the object in a call (issue 8679) or behind another name of the object (issue 9132). It left members of the
object itself out because the test262 runner's stand-in for `$262.createRealm` lists 21 of them, which every program with
the runner's prelude would then hold.

## Implementation Plan

1. **No stand-in realm** (`src/ir/realm/realm-entry.ts`): `typeof __js2wasm_create_realm` is always "function" on this path.
   A program that makes no realm then holds neither copies nor the stand-in; the entry's call stops there. Every test262
   file that uses `createRealm` calls it as `$262.createRealm()`, which `realmCopyCount` counts.
2. **Members of the object** (`src/ir/realm/global-names-by-key.ts`): `memberKey` finds the members whose value the program
   takes, and the scan skips the arm of the runner that only a host without the entry runs. A name a Script declares keeps its
   own home (`isUndeclared` in `builtin-global-binding.ts`, shared with replaced built-ins).
3. **`Math`** (`src/ir/program/native-realm-requirements.ts`): a program whose global object stores `Math` holds its own
   properties, constants included, as one that names a property does (`holdsMathProperties`).

Limits: a program with a `with` statement stores no member name, because the body does not read a stored name from the object. Where code may write any key, `typeof globalThis.Map` and a truth test still stop unless the program also takes the
value. `var Map = globalThis.Map` in a Script stops as before. `globalThis.globalThis` is issue 9233.

Quality: one scan and one predicate for undeclared names, no new pass.

## Acceptance

- `tests/issue-8679-prepared-global-names-by-key.test.ts` agrees with Node on members of the object.
- The 805 proving programs keep their bytes.
- No test262 file that uses `$262` or `globalThis` is lost.
