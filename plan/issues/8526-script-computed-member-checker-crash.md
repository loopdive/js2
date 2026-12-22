---
id: 8526
title: "A Script that stores a function writing this.x under a Symbol crashes the TypeScript 5.9.3 checker"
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

# #8526 -- A Script with a computed member crashes the checker

## Problem

```js
var o = { i: 0 };
o[Symbol.iterator] = function () { this.i = 0; return this; };
```

`compile()` of this Script throws "Cannot read properties of undefined (reading 'flags')", on the ordinary pipeline from
the semantic diagnostics, on the Prepared path from the first query about `this.i`. The same source as a Module, inside a
function, with `var self = this`, with a string key or on a constructor's `prototype` compiles.

**The defect is TypeScript's.** `tsc --allowJs --checkJs` 5.9.3 crashes on these two lines; 7.0.2 checks them. The
binder gives a member with a computed key the symbol of its container as `parent` (`bindAnonymousDeclaration`). A Script
file has no symbol, a Module has one. `getLateBoundSymbol` then reads the members of that missing parent.

#7806 met the same crash at the function and at its assignment, and stopped asking about these two nodes.

## Implementation Plan

Asking differently does not end: with the query about `this.i` avoided, `identifierValueSymbol` in
`function-declaration-values.ts` crashes next, and the diagnostics crash without any query of ours. So:

- A module `src/checker/program-type-checker.ts` with one function, `programTypeChecker`, through which every place of
  `src` takes a program's checker (six, and the diagnostics before their first check). In a JS Script it gives each
  computed member without a parent a symbol without members, one per file. A Module's symbol answers the same there.
- It writes one internal field, only where the binder has the field and left it empty. A source file that a later program
  uses again is complete already. TypeScript itself is not patched. The module goes with TypeScript 5.
- The workaround of #7806 goes (`isFunctionOrClassExpression` before the type query in `walk`).
- Quality criterion: one cure instead of a list of exceptions; no `try`/`catch`.
- Correctness: a Script gets the types and diagnostics of the same Module; every other source keeps its bytes.

## Result

Measured 2026-12-22 against main 151b6e556a.

- 1,225 test262 files are Scripts with such a member. The ordinary pipeline (`compile()` with `target: "standalone"` and
  its diagnostics) was run on 236 of them and 15 small programs: 160 threw this error before, none does now. The 91
  others keep their bytes and their diagnostics.
- The 805 programs of `prepared-byte-identity.mts` keep their bytes.
- `tests/issue-8526.test.ts`: the crashing programs agree with node; three Scripts get the types and diagnostics of the
  same Module; a source file that two programs share keeps its one symbol; a member in a function or a Module is left
  alone; no other file of `src` takes a program's checker.
- The cases of #7806 pass without its workaround.
