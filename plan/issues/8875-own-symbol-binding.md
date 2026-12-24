---
id: 8875
title: "Prepared path: a program's own binding named Symbol does not stop ToPrimitive"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: bug
area: ir
language_feature: symbols
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7934, 7980, 8037]
---

# A program's own `Symbol`

## Problem

```js
var M = {};
(function (M) { function Symbol(n) { this.n = n; } M.Symbol = Symbol; })(M);
function add(a, b) { return a + b; }
add({ valueOf: function () { return 3; } }, 4); // node: 7
```

The Prepared path refuses the whole program: "ToPrimitive of an object in a program that names 'Symbol'". Octane's
`typescript` declares such a function (`TypeScript.Symbol`), and no conversion of an object compiles beside it.

`programObjects` sets `namesSymbol` for every reference spelled `Symbol`, whatever it is bound to. The fact stands for
"some object may have an `@@toPrimitive` the realm does not read", which only the global `Symbol` can cause.

## Implementation Plan

| Module | Change |
|---|---|
| `src/ir/objects/source-plain-objects.ts` | a reference that `resolvesBelowScript` does not set `namesSymbol`; the twice spelled test of a folded `Symbol` becomes `foldsSymbol` |
| `src/ir/analysis/ast-scope.ts` | `resolvesBelowScript` knows a function expression's own name, the one binding below a script it left out |

The existing predicate `resolvesBelowScript` (#7980) answers exactly this and never over-approximates: a reference it
does not know stays a reference to the global. A test by the checker's symbol was tried first; it is not needed, and the
checker merges declarations of several scripts and lib files where the scopes do not.

A program that binds the name and also reaches the global one keeps its stop:

- by name (also in a parameter initializer, where a body `var` is not visible, and in evaluated code): refused, since that
  reference still sets the fact;
- through the global object (`globalThis.Symbol`, a run-time key, `with (globalThis)`), or as a key of
  `Date.prototype`: the realm stops where it is asked for the property it does not hold.

Not part of this: a `Symbol` the script itself declares at its top level, which replaces the global one.

## Acceptance criteria

- The program above and the other binding forms (parameter, `var`, `let`, class, catch parameter, function expression)
  answer as node; the global forms above never give the wrong answer.
- Quality: no new predicate, no host callback, one test of a folded `Symbol`.

## Result

`tests/issue-8875-own-symbol-binding.test.ts`: 17 tests, 13 of them fail without the change (the other four are the three
refusals and the program with only the global `Symbol`). `scripts/prepared-byte-identity.mts` over all 805 proving
programs is byte-identical to main 5bbb7fae62: none of them binds the name.

**2026-12-24, merge with main:** #8880 landed first and removed the refusals themselves, which covers every program of
this issue. The source change above is therefore dropped; the tests stay. Two reads of the global `Symbol` by name (in
the script and in evaluated code) now answer as node does instead of refusing the whole program.
