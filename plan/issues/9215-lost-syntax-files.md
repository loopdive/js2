---
id: 9215
title: "Prepared path: legacy statics of a RegExp subclass, `delete` of a string's own keys, patterns that assign `arguments`, programs without statements"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: multi
goal: ir-full-coverage
sprint: current
related: [9101, 8686, 8150, 7471, 8269, 9180, 9043]
---

# #9215 — Syntax files the Prepared path lost

## Problem

22 test262 files, mostly syntax, pass on the ordinary pipeline and fail on the Prepared path. On main 41d010ca37 with the
open PR of #9101, measured 2026-12-25, 2 of them pass.

```js
class M extends RegExp {} M.input;          // the abort: the accessor had no algorithm; must be a TypeError
delete "Test262"[100];                      // the abort: a string's own keys
[arguments] = [2];                          // refused: "arguments object beyond arguments.length"
let eval; ({ eval = 3 } = {});              // refused: assignment to undeclared identifier
#! only a comment                           // compiled, but the test runner's report check refused a program without units
```

## Implementation Plan

- **Legacy statics.** Old code: `src/codegen/regexp-legacy-static.ts` throws at the read site of a proven subclass. Here
  the accessor functions of the realm get their algorithm, `src/ir/program/regexp-legacy-statics.ts`: a receiver other than
  %RegExp% is a TypeError, %RegExp% itself stays the run-time abort (the last match is not recorded), now by name. The
  realm calls them as it calls `Error.prototype.stack` (#8686, `PROGRAM_ACCESSOR_HALVES`). Held only where a program
  derives a class, holds RegExp and spells the name in a member access.
- The catalog rows of the statics move to `realm-regexp-legacy.ts`, beside `realm-error-stack.ts`, with one table of names
  and ids. `PROGRAM_ACCESSOR_HALVES` moves to `program-accessors.ts`, as it covers two families now.
- **`delete` of a string's own key** answers `false`, or throws in strict code, through the index read that the string
  writes share (`string-own-properties.ts`). The refusal text and its branch go.
- **Patterns.** `argumentsBindingWrite` counts an assignment pattern's target as a rebinding, which the pattern lowering
  stores already. The predicates that ask for a pattern by position move to `bindings/assignment-patterns.ts`, below the
  scope analysis, so that no import cycle forms. The module binding resolver leaves out the property that a shorthand declares; its own shorthand branch
  goes.
- **A program without statements** has no units and compiles to the empty module. The report check
  (`scripts/test262-prepared-request.mjs`) accepts no units and 8 bytes only for a source of comments and space, else units and more. Without that condition a
  module whose import does not resolve would pass: the compiler drops such an import without an error.
- Quality criterion: one concern per module, no second list of names or ids.

## Result

- Gap: 12 of 22 pass, 10 by this issue (five legacy statics, two hashbang, two `for await`, one `delete`), 2 by #9101.
- Guard: 150 of 150 pass. 131 files on patterns with `arguments` and `delete`: 129 pass; the other two
  (`delete/S11.4.1_A3.3_T5.js`, `delete/super-property-null-base.js`) use none of the changed forms.
- `scripts/prepared-byte-identity.mts`: 805 programs, all identical to the base. A program with accessors of its own and
  a RegExp grows by about 40 bytes, for the statics' calls of the dispatcher.

Left:

| Files | Reason |
| --- | --- |
| `in/rhs-yield-present.js` | the result contract of generators, in the open PR of #9043 |
| `for-in/identifier-let-allowed-…` | in the open PR of #9180 |
| `for/scope-body-var-none.js`, `switch/scope-var-none-{case,dflt}.js`, `block-scope/leave/outermost-binding-updated-in-catch-block-…` | direct `eval` |
| `source-phase-import/import-source.js` | `import()` |
| `export-default-asyncfunction-declaration-binding.js` | a property write to a default-exported async function; the module series does not have it either |
| `legacy-accessors/index/this-subclass-constructor.js` | a computed key (`M["$" + i]`): the realm would hold all 21 accessors for any computed read |
| `resize/this-is-immutable-arraybuffer-object.js` | immutable ArrayBuffers do not exist on this path |
