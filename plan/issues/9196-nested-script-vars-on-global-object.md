---
id: 9196
title: "Prepared path: a script's `var` in `with`, blocks and loops is a property of the global object"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 8135, 8143, 8718, 8897]
---

# #9196 — a script's nested `var`s on the global object

## Problem

On the IR path `this.x` stopped the program (`native-realm:builtins:unmodelled:%GlobalObject%`) where the script

- declares `x` in a block, a branch, a loop, a `switch`, a `try` or a `with` body: `if (c) { var x = 1; } this.x`, or
- has a `with` statement anywhere: `var b; with (o) { b = 1; } this.b`.

Three ES5 files of test262 fail for this: `S13.2.2_A18_T1`, `S13.2.2_A18_T2` and `S13.2.2_A19_T7` in
`language/expressions/function` and `language/statements/function` (measured 2026-12-25 on main 8f11aa5af).

## Implementation Plan

`script-var-properties.ts` decides which `var`s are properties. It took only top-level statements, and none in a script
with a `with` statement. Neither limit has a reason today: names in a `with` body resolve past the records like any other.

- `script-var-properties.ts`: drop both limits. The checker has no symbol for a name in a `with` body, so ask
  `identifierValueSymbol`. The test for what can be a property becomes a function of its own.
- `resolves` answers for a declared name too, since an initializer in a `with` body is a PutValue to a reference.
- `module-init-plan.ts`: a nested `var` gets the binding intent a top-level one gets; one helper answers for both.
- `from-ast.ts`: a declaration that writes an existing binding (a catch parameter) is asked for before a property.
- Speed: where the global object only escapes (`f(this)`), a `var` of a block or loop stays a binding. A loop
  counter as a property is slow, and such a program compiled to a binding before.

Acceptance: the three files pass, no file is lost among those with `with` or `this`, programs without such a read keep
their bytes. Code quality: no second list of conditions for nested `var`s; `scriptVarProperties` does not grow.

## Limits

- The variable of a `for (var k in o)` or `for (var x of o)` head and the names of a pattern stay bindings: reading them
  through the global object aborts, as before.
- `Object.keys(this)` and other lists of all keys abort, as before.

## Result

Measured 2026-12-25 on the IR path, standalone, together with #8897 (PR 8944, on whose branch this change is based),
against main 28c6ba0ef: 376 files with a `with` statement, or with `this` and a `var`. 351 pass, 324 on main: 27 won (the
three files above and the `unscopables-with` family of later editions), none lost.

The review found that a `var` redeclaring a catch parameter (`catch (e) { var e = 5; }`) wrote the property instead of
the parameter, and that a loop counter that is also declared at top level became a property where the global object only
escapes. The declaration now asks for the existing binding first, and such a counter stays a binding.
