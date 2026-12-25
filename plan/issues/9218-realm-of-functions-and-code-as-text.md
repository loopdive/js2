---
id: 9218
title: "Functions and code of a second realm: `new other.Function()`, `other.eval`, GetFunctionRealm"
status: in-progress
assignee: ttraenkler/cross-realm
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: l
feasibility: hard
reasoning_effort: max
task_type: feature
area: ir
language_feature: cross-realm
goal: ir-full-coverage
sprint: current
parent: 8781
related: [8679, 8781]
loc-budget-allow:
  # 2026-12-25 (#9218): the selectors of the Error prototypes and the export of eval's id; the one list of selectors.
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-25 (#9218): passes the target of the program's realm code beside the other per-program plans.
  - src/ir/prepared-program/program-source.ts
---

# Functions and code of a second realm

## Problem

Issue 8781 gives a program that calls `$262.createRealm()` a copy of its realm per call. A function that is not a built-in
still belongs to the module's own realm, and a copy runs no code given as text. Of the 195 test262 files with the feature
`cross-realm`, 81 pass on main 28c6ba0ef joined with that slice (`prepared-census.mts --harness real`, 2026-12-25); 57 of the
114 others end at `new other.Function()`.

## Implementation Plan

1. **Code as text** (`src/frontend/eval/realm-code.ts`). In a program that makes realms, the texts the source gives a member
   `eval`, `Function` or `constructor` become one function at the end of the Script, `__js2wasm_realm_code(kind, a, b, c)`. The
   built-in caller and `new` of a value call it (`dynamic-realm-code.ts`). They run in the realm of the built-in, so the realm-copy
   pass gives each realm its version. A text that is missed or cannot be written stops at the call.
2. **[[Realm]] of a source function** (`realm-of.ts`). A copy's version of the function that makes a source function's bag brands
   the bag with the copy's number; `realm-of` reads it. No cost in a program without realms.
3. **GetPrototypeFromConstructor's default** (`default-prototype-family.ts`, `dynamic-default-prototype.ts`): one shared function
   per default prototype, which runs in the realm of its operand and forwards a bound function or a proxy to its target.
4. `Reflect.construct` runs in the realm of its target, as `new` of a value does.

Reused: the routing of `IrFunction.realmOfParameter`, the shared-function families, the realm's identity tests.

**Acceptance.** Every ordinary program keeps its bytes (`prepared-byte-identity.mts`); no test262 file that passes stops
passing; the listed files pass; no arm is copied per constructor.
