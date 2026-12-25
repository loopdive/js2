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
- `src/ir/bindings/identifier-read.ts`, beside the read's classification: `writesScriptProperty`, the one answer for "a write of this unbound
  name stores into the global object's property": a Script property (`readsScriptVarProperty`) or a name every read
  asks the global object for (`unboundGlobalName` → `"global-object"`). The plain, compound and update writes of
  `from-ast.ts` ask it, instead of three copies of the Script-property test.
- No change to `script-var-properties.ts` (eval lane): its realm keys stay excluded; PR 9168 (#9254) covers names the
  global object inherits, which `rebound` keeps out of the `"global-object"` answer, so the two do not overlap.

Acceptance: the three files pass; probes for `Object`, `Number`, `Array`, `String`, `Boolean`, `Math`, `JSON`,
`RegExp`, `Function`, `Error`, `Date` (read back, `typeof`, compound/update, strict code, a function, a closure, a
for-in head, a pattern, `delete`, a shadowing parameter) agree with node; zero losses on the ES5 and ES2015 guards.
Code quality: no new lowering arm; the write reuses the Script-property store, and one predicate replaces three
copies of the test.

## Result

Measured 2026-12-25 on f57984a02, `prepared-census --harness real`:

- family (`built-ins/global/10.2.1.1.3-4-22.js`, `-27.js`, `Object/getOwnPropertyNames/15.2.3.4-2-4.js`): 0/3 → 3/3.
- ES5 guard (1,474 files, base main aa831868f): 1,363 → 1,364 pass, 0 lost.
- ES2015 guard (600 files, base main aa831868f): 509 → 509 pass, 0 lost.
- Prepared byte identity (`scripts/prepared-byte-identity.mts`, 805 programs): empty diff against f57984a02.

The other non-passing ES5 files that write a built-in's name (`language/statements/function/13.0-*-s.js`,
`statements/variable/12.2.1-*-s.js`) write `eval` or `arguments` inside `Function`/`eval` texts and wait for that lane.

Tests: `tests/issue-9370-builtin-global-stores.test.ts`.
