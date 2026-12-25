---
id: 9218
title: "Functions and code of a second realm: `new other.Function()`, `other.eval`, GetFunctionRealm"
status: done
assignee: ttraenkler/cross-realm
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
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

1. **Code as text** (`src/ir/realm/`: `realm-texts.ts` finds the texts, `realm-code-text.ts` writes them, `realm-code.ts`
   finds the function again). In a program that makes realms, the texts the source gives a member
   `eval`, `Function` or `constructor` become one function at the end of the Script, `__js2wasm_realm_code(kind, count, a, b, c)`. The
   built-in caller and `new` of a value call it (`dynamic-realm-code.ts`). They run in the realm of the built-in, so the realm-copy
   pass gives each realm its version. A text that is missed, or whose meaning there is not proven the one it has as a Script, stops at the call.
2. **[[Realm]] of a source function** (`realm-of.ts`). A copy's version of the function that makes a source function's bag brands
   the bag with the copy's number; `realm-of` reads it. No cost in a program without realms.
3. **GetPrototypeFromConstructor's default** (`default-prototype-family.ts`, `dynamic-default-prototype.ts`): one shared function
   per default prototype, which runs in the realm of its operand and forwards a bound function or a proxy to its target.
4. `Reflect.construct` runs in the realm of its target, as `new` of a value does, and takes RegExp as a target.
5. **Errors of a finished derived construction** (`construction-failure.ts`) are the errors of the realm that runs the `new`:
   the class's trampoline marks its record, and the code around the construction throws.
6. `%ThrowTypeError%` called through a value (`dynamic-prototype-methods.ts`).

Reused: the routing of `IrFunction.realmOfParameter`, the shared-function families, the realm's identity tests.

**Acceptance.** An ordinary program keeps its bytes (`prepared-byte-identity.mts`) unless it reads an arguments object's
descriptors, passes RegExp to `Reflect.construct` or has a derived class with a constructor of its own (points 4 to 6); no test262 file that passes stops
passing; the listed files pass; no arm is copied per constructor.

## Known limits (each a named stop, no wrong answer, but the last)

- `eval` of a text that is strict, writes a name of the Script, or holds one in a function; a `var` through `evalScript`.
- `super()` of a built-in by a newTarget of another realm whose `prototype` is no object.
- `class M extends other.Array {}` with a `super()`.
- A text the IR cannot lower (a tagged template, a direct `eval`) stops every text of the program: they are one function.
  Once tagged templates are lowered, a second `eval` of the same text must make a template object of its own.
- `Object.assign({}, other)`, `Reflect.ownKeys(other)`, `other["Ma" + "p"]`; more than 63 realms.
- `other[key] = f` with a computed key that names a built-in: a text still reads the realm's own built-in.

`$262.createRealm` tests take the real %Iterator%: the runner's stand-in is a function of the program, so an object it constructs
for another realm's newTarget is no heir of that realm's `%Iterator.prototype%` (`scripts/test262-iterator-binding.mjs`).

## Result

2026-12-25 at beca5a265, `prepared-census.mts --harness real`: 183 of the 195 files pass (81 before), 178 of the 180 up to ES2026.
`language/expressions/tagged-template/cache-realm.js` waits on issue 9123 and
`language/types/reference/put-value-prop-base-primitive-realm.js` on a proxy as the prototype of an existing object. The other ten
are ES2027 (7) and ShadowRealm (3). The 805 proving programs keep their bytes.
