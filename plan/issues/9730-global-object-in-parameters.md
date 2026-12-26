---
id: 9730
title: "Built-ins reached through the global object behind a parameter or by a computed name"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: test262-conformance
related: [8679, 8897, 9345, 9575, 9306]
---

# #9730: built-ins reached through the global object behind a parameter or by a computed name

## Problem

48 files of `staging/` stop at `unmodelled:%GlobalObject%` (main 830afd8b6, 2026-12-26, census with the real harness).
The realm stores a built-in on its global object only where the source spells the name beside that object. SpiderMonkey's
helper files, included by most of `staging/sm`, do it another way:

```js
(function (global) {
  const { Reflect } = global; // the object is a parameter
  const { apply } = Reflect;
})(this);
new this[names[i]](1); // the name is computed
```

Behind that first stop three smaller gaps show: a method read by its second name (`""["trimLeft"]`), a method that runs
without its receiver (`(c ? o.f : g)()`), and a Set method that gets a `Proxy`.

## Implementation Plan

Everything extends the scan that exists (`src/ir/realm/global-names-by-key.ts`, #8679); no new module.

- `globalObjectTest`: an argument that may be the global object makes the parameter of the called function one, for a
  function called at once and for a declared one.
- `computedKeys`: a member access by a computed key holds every built-in the sources spell. Such a name is only stored:
  the bare name stays the built-in, so arithmetic on `Math` compiles as before, and a write of the property stops by
  name. `this[type.name] = …` says that a built-in is replaced, so there the bare names read the object.
- `builtin-global-binding.ts`: a built-in the program may have replaced is read from the global object inside a `with`
  too. The object records of the `with` have been asked before.
- `METHOD_ALIASES` (`src/shared/contracts/realm-method.ts`) replaces the table for `trimLeft`/`trimRight` and the row for `toGMTString`; the
  scan of unspelled method names reads the same table.
- `answeringOperands` next to `yieldsEitherOperand` (`analysis/carrier-expression.ts`): the operands that may be an
  expression's value. It replaces the operator table of `global-names-by-key.ts`.
- `receiverless-calls.ts`: a call through an operator, or of a template's tag, may run a method without a receiver.
- `dynamic-set-algebra.ts`: `size`, `has` and `keys` are read by the operation that asks a proxy.
- Acceptance: the files below pass, nothing else changes its verdict, no second scan of the sources for the same fact.

## Result

Measured on 2026-12-26 on main 830afd8b6 plus this change (census, real harness):

- 33 of the 48 files pass; all 48 failed before.
- 891 other test262 files that use the changed code (computed members of the global object, second names, tagged
  templates, all Set methods, global code): 860 pass, 17 are negative tests the census skips, 14 fail and fail on main
  too.
- A program that reads the global object by a computed key holds the built-ins it names: 178 KB become 730 KB without
  optimization. Bare uses of the built-ins compile as before. Other programs do not change.
- Review with fresh context: about 50 programs against Node, no wrong answer. It found that arithmetic on `Math`
  stopped beside a computed key; fixed, with a test.

Left for later, by cause: seven `Set/*` files need a `Proxy` as prototype of an existing object, one needs
`Object.freeze` of the global object, the rest are in the typed arrays or in a second realm.

## Tests

`tests/issue-9730-global-object-in-parameters.test.ts` (15 programs, each against Node). One row of
`tests/issue-8679-prepared-global-names-by-key.test.ts` expected a stop where the program now gets the right answer; it
now composes the name from parts. Rows of the tests of #7608, #8551, #8572 and #8875 that expected a stop at such a
program compare its answer with Node now; two rows of #8551 and one of #8875 were out of date on main.
