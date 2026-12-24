---
id: 9169
title: "Prepared path: object literals and `var` patterns in a `with` body, and names written as properties of the global object"
status: done
completed: 2026-12-25
created: 2026-12-24
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8135, 8004, 7586, 9090, 8115]
---

# #9169 — `with` bodies and names of the global object

## Problem

Four ES2015 files failed on the Prepared path (census of main 1684a0b17, 2026-12-24), for three reasons:

- `this.x = 5; x` at the top of a script, and `globalThis.x = 5; x`, had no binding ("identifier is not in scope").
  The same for a key of `Object.prototype` (`toString`) where code may write the global object
  (`global-code/unscopables-ignored.js`, `statements/with/binding-not-blocked-by-unscopables-non-obj.js`).
- A method, getter or setter of an object literal in a `with` body was refused (`statements/with/unscopables-inc-dec.js`).
- A `var` pattern in a `with` body was refused
  (`destructuring/binding/keyed-destructuring-property-reference-target-evaluation-order-with-bindings.js`).

## Implementation Plan

- `realm/builtin-global-binding.ts`: TypeScript declares the name that `this.x = …` or `globalThis.x = …` writes.
  `isGlobalPropertyWrite` names that declaration, and the name stays unbound, so that a read asks the global object. The
  `with` fallback in `source-dynamic-contracts.ts` asks the same predicate instead of its own copy. A key inherited from
  `Object.prototype` that code may shadow is read from the global object too, whose [[Prototype]] answers it, where it is
  a method the realm holds (`isObjectPrototypeMethod`, which `identifier-read.ts` asked in its own words).
- `lowering/object-environment.ts`: a member of an object literal is a closure like a function expression; it captures the
  records already. A strict closure's write past the records throws where the global object has no such property, instead
  of creating it. `lowerObjectEnvironmentVarList` hands a pattern to the walk that assigns a loop head's `var` pattern.
- `from-ast.ts`: a `LeafBinder` resolves where a name's value goes before the value is read (§14.3.3), which a loop head's
  pattern did after it. `hoistedLeafBinder` is the one binder for names that are hoisted already.
- `functions/function-hoisting.ts`: the leaves of a `with` body's pattern are hoisted names of the function.

Acceptance criteria: the four files pass and none is lost; one walk for the patterns that store to hoisted names.

Not covered: a plain write of a name that exists only as `globalThis.x` (`globalThis.x = 1; x = 2`) is refused as before,
and so are bare `constructor` and `__proto__` where code may write the global object, and a function declaration, a class, a generator and an async function in a `with` body.

## Result

Measured on 2026-12-24 (IR path, standalone), against CI's IR run of main a42d547b4: of the 600 files of the editions
through ES2015 that hold a `with`, a write of `this.x` or `globalThis.x`, or lie in `global-code`, the four of the problem
pass now and none is lost. The 805 programs of `scripts/prepared-byte-identity.mts` are byte-identical to main.
`tests/issue-9169-with-literals-patterns-global-names.test.ts` compares each form with node.
