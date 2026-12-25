---
id: 9370
title: "Prepared: a bare write of a built-in global's name (`Object = 12`) replaces the global object's property"
status: done
completed: 2026-12-25
assignee: ttraenkler/global-builtin-stores
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
sprint: current
feasibility: easy
task_type: implementation
area: ir
es_edition: ES5
goal: ir-full-coverage
related: [8762, 9254]
---

# #9370 — bare stores to a built-in global's name

## Problem

In ES5 the built-in globals are writable, configurable, non-enumerable properties of the global object (§15.1). A
Script may replace one by a bare write; later reads of the name see the store, while the built-ins keep their
intrinsics. On the Prepared IR path (main f57984a02, 2026-12-25) any program doing so is a compile error:

- `var objBak = Object; try { Object = 12; } finally { Object = objBak; }` →
  `ir/from-ast: identifier "Object" is not in scope in <module-init>`;
- `Boolean = "b"` alone → `assignment to undeclared identifier "Boolean"`.

test262 ES5 files: `built-ins/global/10.2.1.1.3-4-22.js`, `10.2.1.1.3-4-27.js`,
`built-ins/Object/getOwnPropertyNames/15.2.3.4-2-4.js` (all compile errors in the ES5 census of main aa831868f).

## Implementation Plan

#8762 already models a built-in the program replaces through the global object (`globalThis.Symbol = …`): the name
goes into `stored` and, where code may write its key, into `live`; a live name is read off the global object
(`unboundGlobal` answers `"global-object"`). A bare write was counted as a replacement (`rebound` → `stored`) but not
as a write of the key, so the name was neither pristine nor live, and the write had no target.

- `src/ir/realm/builtin-global-binding.ts`: a replaced name (a write of it, no declaration) is live, since its write
  is one of the global object's key.
- `src/ir/bindings/identifier-read.ts`, beside the read's classification: `storesGlobalObjectProperty`, the one
  answer for "this unbound name is a global object property its reads and writes share": a Script property
  (`readsScriptVarProperty`) or a name every read asks the global object for (`unboundGlobalName` →
  `"global-object"`). The plain, compound and update writes of `from-ast.ts` and `readsDynamicGlobal`
  (`function-object-lowering.ts`) ask it, instead of four copies of the test.
- `src/ir/realm/script-property-reference.ts`: `throwIfUnresolvable` also checks a `"global-object"` name, which a
  `delete` may have removed, so a compound write (GetValue) and a strict plain write (PutValue, §6.2.5.6 step 3.a)
  of a deleted built-in throw a ReferenceError.
- No change to `script-var-properties.ts` (eval lane): its realm keys stay excluded; PR 9168 (#9254) covers names the
  global object inherits, which `rebound` keeps out of the `"global-object"` answer, so the two do not overlap.

Acceptance: the three files pass; probes for `Object`, `Number`, `Array`, `String`, `Boolean`, `Math`, `JSON`,
`RegExp`, `Function`, `Error`, `Date` (read back, `typeof`, compound/update, strict code, a function, a closure, a
for-in head, a pattern, `delete`, a shadowing parameter) agree with node; zero losses on the ES5 and ES2015 guards.
Code quality: no new lowering arm; the write reuses the Script-property store, and one predicate replaces three
copies of the test.

## Review

Adversarial review, 2026-12-25:

1. BLOCKER, compound or strict write to a built-in after `delete` did not throw. Fixed: `throwIfUnresolvable`
   treats a `"global-object"` name as possibly absent (above). The reviewer's probes (sloppy and strict `Math += 1`,
   strict `Number = 1` after `delete`, sloppy re-creation) are cases in the test file and agree with node. The
   non-built-in strict case (`"use strict"; if (…) globalThis.foo = 1; foo = 2` → no ReferenceError) is older than
   this change and not reached by it: `foo` is a Script property whose `mayBeAbsent` answer comes from
   `script-var-properties.ts`, owned by the eval/global-object lane; left to that lane.
2. SHOULD-FIX, duplicated predicate. Fixed: renamed to `storesGlobalObjectProperty`; `readsDynamicGlobal` calls it.
3. NIT, `Number = Number + 1` / `Number += 1` with `Number` still the built-in: base refused (compile error), this
   branch traps at run time. The trap is older and unrelated to the store: `"" + Number` alone traps the same way
   (a built-in function converted to a string). Both are failures; no test262 file in the guards changes verdict.

## Result

Measured 2026-12-25 after the review fixes, branch merged with main fe3d4fbe9, bundles rebuilt,
`prepared-census --harness real --jobs 1`:

- family (`built-ins/global/10.2.1.1.3-4-22.js`, `-27.js`, `Object/getOwnPropertyNames/15.2.3.4-2-4.js`): 0/3 → 3/3.
- ES5 guard (1,474 files, base main aa831868f): 1,363 → 1,365 pass, 0 lost.
- ES2015 guard (600 files, base main aa831868f): 509 → 510 pass, 0 lost.
- Prepared byte identity (`scripts/prepared-byte-identity.mts`, 805 programs): empty diff against main fe3d4fbe9.

The other non-passing ES5 files that write a built-in's name (`language/statements/function/13.0-*-s.js`,
`statements/variable/12.2.1-*-s.js`) write `eval` or `arguments` inside `Function`/`eval` texts and wait for that lane.

Tests: `tests/issue-9370-builtin-global-stores.test.ts`.
