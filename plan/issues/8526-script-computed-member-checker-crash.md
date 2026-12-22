---
id: 8526
title: "A JS file that stores a function writing this.x under a Symbol can crash the TypeScript 5.9.3 checker"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: checker
language_feature: symbols
goal: ir-full-coverage
related: [7806]
---

# #8526 -- A computed member outside a container with a symbol crashes the checker

## Problem

```js
var o = { i: 0 };
o[Symbol.iterator] = function () { this.i = 0; return this; };
```

`compile()` of this Script throws "Cannot read properties of undefined (reading 'flags')", on the ordinary pipeline from
the semantic diagnostics, on the Prepared path from the first query about `this.i`. The same source as a Module, inside a
function, with `var self = this`, with a string key or on a constructor's `prototype` compiles. It throws in a Module
too where a class's static block holds it, and in a CommonJS file that writes the member before its first
`module.exports = …` or `exports.x = …`.

**The defect is TypeScript's.** `tsc --allowJs --checkJs` 5.9.3 crashes on these two lines; 7.0.2 checks them. The
binder gives a member with a computed key the symbol of its container as `parent` (`bindAnonymousDeclaration`). Three
containers have none: a Script file, a CommonJS file up to its first export, which gives it one, and a class's static
block. `getLateBoundSymbol` then reads the members of that missing parent.

#7806 met the same crash at the function and at its assignment, and stopped asking about these two nodes.

## Implementation Plan

Asking differently does not end: with the query about `this.i` avoided, `identifierValueSymbol` in
`function-declaration-values.ts` crashes next, and the diagnostics crash without any query of ours. So:

- A module `src/checker/program-type-checker.ts` with one function, `programTypeChecker`, through which every place of
  `src` takes a program's checker (six, and the diagnostics before their first check). In a JS file it gives each
  computed member without a parent a symbol without members, one per file. The missing parent itself is the test, so no
  rule about Scripts, functions or classes is needed. A Module's symbol answers the same there.
- It writes one internal field, only where the binder has the field and left it empty. A source file that a later program
  uses again is complete already. TypeScript itself is not patched. The module goes with TypeScript 5.
- The workaround of #7806 goes (`isFunctionOrClassExpression` before the type query in `walk`).
- Quality criterion: one cure instead of a list of exceptions; no `try`/`catch`.
- Correctness: a Script gets the types and diagnostics of the same Module; every other source keeps its bytes.

## Result

Measured 2026-12-22 against main 151b6e556a.

- The ordinary pipeline (`compile()` with `target: "standalone"`) and its diagnostics on 351 sources: 227 of the 1,225
  test262 Scripts with such a member, 120 other test262 files that assign to a computed key, and 4 small programs. 156
  threw this error before, none does now. The 195 others keep their bytes and their diagnostics.
- The 805 programs of `prepared-byte-identity.mts` keep their bytes.
- `tests/issue-8526.test.ts`: the crashing programs agree with node; a class's static block and, through
  `compileFiles`, a CommonJS file compile; three Scripts get the types and diagnostics of the same Module; a source file
  that two programs share keeps its one symbol; members with a parent are left alone; an expression of 20,000 operands
  does not overflow the walk; every question `src` asks TypeScript's checker comes after the cure.
- The cases of #7806 pass without its workaround.
- By the review's measurement, four small Scripts compile on the ordinary pipeline now and give a wrong value there, the one the same text gives as a
  Module on main: a nested arrow, `const k = "x"; o[k] = …; o.x()`, `this.i = "s"`, and a user Symbol as key. That
  pipeline is frozen. The Prepared path is right in all four.
