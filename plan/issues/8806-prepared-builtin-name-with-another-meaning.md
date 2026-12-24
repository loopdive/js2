---
id: 8806
title: "Prepared IR path: a local named like a built-in leaves the built-in readable, and `{ Map }` reads it"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: identifiers
goal: ir-full-coverage
assignee: ttraenkler/fnames
related: [7354, 7350, 7672, 8547, 8551]
---

# #8806 — a built-in whose name also means something else

## Problem

```js
function f(Map) { return Map; }
new Map([[1, 2]]).size;             // Prepared path: unknown class "Map"
const o = { Math };                 // Prepared path: identifier "Math" is not in scope
```

1. One local, parameter or pattern element named like a built-in, anywhere in the program, makes every read of that
   built-in fail. Node's and Deno's sources do this in every file: `const { Map, Promise } = primordials` inside a
   function, beside `primordials["Map"] = Map`.
2. A shorthand property of a built-in is refused, also without any local.

## Cause

1. `pristine` in `src/ir/realm/builtin-global-binding.ts` answers "this identifier reads the unchanged built-in". It
   refused every name that some source binds or assigns, by its text. Only a binding or a write that may be the global
   one can change what the global holds. For the other identifiers of that text the checker's symbol already tells the
   local from the built-in.
2. `makeIrAmbientBindingPredicate` asked the checker for the symbol at `Math` in `{ Math }`. That symbol is the new
   property. The value has a symbol of its own (`identifierValueSymbol`).

## Implementation Plan

**Measured** on main 00ae084be9, 2026-12-23, JavaScript mode, one module per program, compared with node 22: 18 built-in
names, each with 11 kinds of local of the same name (parameter, `const`, `let` that is written, pattern element, block,
captured `var`, function expression, inner function, inner class, catch variable, parameter of an arrow), the built-in
used at top level and in a function. 0 of 198 programs run. Of 10 programs with a shorthand property, 2 run.

1. `bindingFacts` also records `rebound`: the names whose declaration may be the global binding (`mayIntroduceGlobal`,
   and not in a module, whose top level is its own scope), and the names a write may store into globally
   (`mayWriteGlobal`): bound neither below the script nor by their module's top level (`resolvesBelowGlobal`), or a
   member of a global-object alias. `pristine` and the two other answers that asked "does any source bind the name"
   (`unchangedGlobalMember`, a key inherited from `Object.prototype`) ask `rebound`. `stores`, the writes that may
   create a global, asks the same rule: it is `rebound` without the writes that need the global to exist.
2. One thing the checker does not see: a block function in a sloppy function also makes a `var` of that function (Annex
   B.3.2). `pristine` therefore says no where `resolvesToSourceBinding` finds a binding around the identifier.
3. Direct eval needs no rule: a literal eval's text becomes a source of the program only in global code outside scopes
   with bindings of their own (`runsInGlobalCode`), so it reads no local; any other eval stops the program by name.
4. `makeIrAmbientBindingPredicate` uses `identifierValueSymbol`.
5. Refactoring of the touched file: what a declaration binds its name to moves to
   `src/ir/realm/declared-name-binding.ts`, which names a node writes and whether a write reaches the global to
   `src/ir/realm/name-writes.ts`. `builtin-global-binding.ts` gets 141 lines shorter and its walk (`bindingFacts`) only
   collects. `valueless-global-vars.ts` and two users of `GLOBAL_ALIASES` no longer import from the module of the
   answers. In `module-bindings.ts` two copies of the loop that skips parentheses and type assertions become
   `skipOuterExpressions` (16 lines less).

Not here: storage for a replaced built-in (`Map = 1`), which stays refused; a read of a function's own `let` before its
declaration (PR 8532).

**Correctness:** the programs above agree with node; a name the program rebinds never reads the built-in; a program
without a second meaning of a built-in's name and without such a shorthand keeps its bytes.
**Quality:** one rule for "may replace the global", no new checker query, no new walk of the sources;
compile time stays linear in the number of writes.

## Result

Measured 2026-12-23 against main at the same commit (the first five rows before the review):

- 180 of the 198 programs run and agree with node; the 18 others stop at `typeof` of a named function expression
  inside itself, which is refused for any name. No program that ran before is lost, and none answers wrongly.
- All 10 shorthand programs run.
- 37 scripts written to break the rule (Annex B functions, `with`, eval, loop heads, patterns, `delete`, writes from
  closures, class names): no wrong answer; 10 more run than on main.
- 35 programs compiled on main and here: the 27 without such a shorthand have identical bytes on the Prepared path, and all
  35 on the ordinary standalone pipeline.
- `scripts/prepared-byte-identity.mts` on main and here: same output for all 805 rows (repeated after the review, main
  d2e797edd0).
- Deno's `00_primordials.js` and Node's `primordials.js`, with the gaps other PRs own cut out, compile whole with the
  cuts' table of built-ins in front, which they did not before.

## Review

An adversarial review, 2026-12-23, found:

- **Three tests asserted the old rule** (`issue-7363-eval-a4`, two rows, and `issue-7354-str2-to-string`): a function's
  own `eval` or `String` refused the program. They are answering rows now; a write of the global beside another function's
  own name takes their place as the refusing row.
- **Compile time grew with writes times names**: `resolvesBelowScript` built one set of all enclosing names per write. It
  walks the scopes and stops at the first that binds the name. The walk over 3,000 `let`s and 20,000 writes in one
  function: 251 ms on main, 3,655 ms before, 276 ms now.
- **A module's own written top-level binding still blocked the built-in elsewhere.** `resolvesBelowGlobal` adds the names
  a module's top level binds, exactly: neither a `declare` nor a class static block's `var` counts. 15 kinds of such a
  binding: the 10 that this path lowers agree with node (none ran on main); 13 programs that write the real global are
  refused.
- **Two rules decided whether a write reaches the global.** `stores` and `rebound` share `mayWriteGlobal`. So
  `{ let q = 1; q = 2; } typeof q` reads an absent global instead of stopping.
- **`bindingFacts` grew**: the writes a node makes are `nameWrites` in a module of their own.

A second review, 2026-12-24, of the merge with main 685d94bc61 (about 135 programs, no wrong answer and none lost) found
two rows still refused: a script's `var Map;` without a value (#7672) beside a function's or a block's own `Map`.
`valuelessGlobalVars` asks `mayWriteGlobal` now, which leaves `resolvesInFunctionVarEnvironment` without a user (removed),
and `pristine` ignores a script's repeated `var`. `resolvesBelowScript` also no longer counts a block function of a
static block, whose code is strict.
