---
id: 8352
title: "Prepared IR path: a shorthand `{ a }` reads and writes the Script var that is a global-object property"
status: done
assignee: ttraenkler/claude-es2025
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-21
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8042, 8143, 8334]
---

# #8352 — shorthand references to Script vars

## Problem

`var a; ({ a } = { a: 5 }); delete this.q;` is refused with "assignment to undeclared identifier a". A program that
observes the global object (here `this`; in test262 `propertyHelper.js`) stores its `var`s as properties of that object,
and `scriptVarProperties` asks the checker which references reach them. For the name in a shorthand `{ a }` the
checker's `getSymbolAtLocation` answers the **property** `a` of the literal, never the variable, so the reference looked
unbound. The same question decides whether a sloppy write creates a global property, so `({ unresolvable } = {})` was
refused too.

Seen in `language/statements/for-of/dstr/obj-rest-valid-object.js` once object rest is lowered (#8334), and 53 rows of the
official IR run (main `16b7a835`) carry the text, 19 of them for this cause.

## Implementation Plan

- `src/ir/realm/script-var-properties.ts` and `blockVarProperties` (`annexb-block-function-values.ts`) ask
  `identifierValueSymbol` (`src/shared/binding-writes.ts`), the existing answer to "which binding does this identifier
  read", instead of `getSymbolAtLocation`.
- The same scan counted a write of an Annex B block function's name as creating a property although the function's `var`
  already is that property; the program then failed its own validation. Those names leave the created set.
- The same question picked the wrong symbol for a function declaration: `declarationsReadAsValues`
  (`function-declaration-values.ts`) and `resolveBinding` (`program-source-units.ts`) asked `identifierValueSymbol` only in
  a Module. Both now ask it in a Script too (found in review).
- Code-quality criterion: no new predicate; the two Module-only conditions go.

## Acceptance criteria

- Shorthand reads and writes, with and without default, of a Script var, an undeclared name and a block function agree
  with node, as does the shorthand of a function declaration, at the top level and inside the block declaring it; a
  parameter of the same name is untouched; strict code throws the ReferenceError.
- No lost pass among 300 related passing files.

## Result

2026-12-21, `prepared-census.mts --harness real`. The 53 files with the text: 0 → 19 pass. 321 related passing files:
258 pass, 63 negative tests skipped, 0 lost. Both `obj-rest-valid-object.js` files pass once this is combined with object
rest (#8334).

The other 34 stop elsewhere: compound assignment in closures (11), `arguments` (5), `eval` (2), and single causes such
as writes to `undefined`, `NaN` and `Infinity`.

The official runner (`TEST262_COMPILER_PATH=ir`, standalone) on the 53 files plus 52 of the passing ones agrees on every
file: 19 gained, 0 lost.

After review (2026-12-22): shorthands of function declarations too. Another 330 related files (Annex B, `with`, blocks,
functions, object literals and assignments): 253 pass, 77 negative tests skipped, 0 lost; the 53 files stay at 19.
