---
id: 7713
title: "Prepared path: the global Symbol and Symbol.iterator keys in Script goal (acorn M1)"
status: in-progress
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7773, 7684]
depends_on: [7773]
---

# The global `Symbol` in Script goal

## Problem (measured)

acorn M1 is compiled in Script form (the acceptance tool's default, `--form script`). INT tree 15
(acorn-int `ca7bba5a` + #7695 + #7704) refuses the whole program with
`body-shape-rejected: ir/from-ast: identifier "Symbol" is not in scope in <module-init>`, at acorn's last
top-level statement:

```js
if (typeof Symbol !== "undefined") { pp[Symbol.iterator] = function () { /* never called on M1 */ }; }
```

With that statement peeled, tree 15 completes M1 (INT, 2026-12-05). #7773 (PR #7812, `19f8c9ec`, held)
implements `typeof Symbol`, the native `Symbol.iterator` key and `recv[Symbol.iterator]` reads and writes,
but only where every source is a Module: `isolatedSymbolBinding` in `src/ir/source-dynamic-contracts.ts`
requires Module goal throughout, a pristine `Symbol` global, no dynamic code and no global-object alias.
A Script keeps the refusal.

## Implementation Plan

Stacked on #7773 (branch `codex/prepared-module-iterator-keys`, `19f8c9ec`); lands after it.

**Target:** one predicate, `isolatedSymbolBinding` in `src/ir/source-dynamic-contracts.ts`, extended so a
Script program qualifies when nothing in the whole program can replace the global `Symbol` binding. The
#7773 kernel (`src/ir/dynamic-member-keys.ts`, the native Symbol pool, the object kernel, the `typeof`
fold in `ambientTypeofIdentifierTagFromAst`) is reused unchanged; no second key or binding mechanism.

What a Script adds over a Module, and what the proof must exclude in every source:

1. A top-level `var Symbol` / `function Symbol` (a global declaration) and any assignment to the bare name
   (a sloppy implicit global write): the existing pristine-global proof (`pristineBuiltinGlobal`,
   `builtin-global-binding.ts`) already rejects a name with a binding or a write; confirm it covers both
   and reuse it rather than re-walking.
2. A write of the key `Symbol` on the global object through a receiver that is not spelled
   `globalThis`/`self`/`window` (already excluded by `usesGlobalAlias`): the Script-level `this`, and the
   `this` of a sloppy function called without a receiver. Exclude these by key, not by receiver: no member
   write in the program stores or defines the key `Symbol` (the `writes` that `bindingFacts` in
   `builtin-global-binding.ts` already collects, including computed keys that may be any key), so a
   sloppy `this` that is never used to write `Symbol` does not block the proof (acorn's prototype methods
   use `this` everywhere).
3. Dynamic code (`eval`, `Function`) stays excluded, as in #7773.

The Module requirement is then replaced by these Script conditions for Script sources; Module sources keep
#7773's rule. No defensive branch for a case the proof already excludes.

**Reuses:** #7773's kernel and predicate; the pristine-global proof and its member-write census. **Removes:**
nothing duplicated; the Module-only clause becomes one goal-dependent condition in the same predicate.

**Code-quality acceptance:** the change is confined to the predicate (plus, if needed, one exported query
on the existing write census in `builtin-global-binding.ts`); no new module; no copy of #7773's key or
access paths; budgets hold without a grant.

**Bytes:** gc/JS-host output identical (`byte-diff-corpus --corpus sample`); `check:prepared-bytes`
changes only for programs that now compile a Script `Symbol` use.

## Acceptance

- `if (typeof Symbol !== "undefined") { var it = Symbol.iterator; }` and acorn's
  `pp[Symbol.iterator] = function () {…}` shape compile and agree with node in Script goal.
- Script programs that can replace `Symbol` keep the refusal: top-level `var Symbol`, `function Symbol`,
  `Symbol = 1` (sloppy), `this.Symbol = 1` at Script top level, `globalThis.Symbol = 1`, a sloppy
  function writing `this.Symbol`, a computed-key write that may be `"Symbol"`, `eval`.
- #7773's tests still pass; new tests in `tests/issue-7713-prepared-script-symbol.test.ts`.
- INT: acorn-int + #7695 + #7704 + this branch completes M1 with no peels.

## Result

**What the predicate proves.** `isolatedSymbolBinding` now asks `programIsolatesSymbol`
(`src/ir/source-dynamic-contracts.ts`), one goal-dependent condition over every source on top of the pristine
`Symbol` name: no source runs dynamic code or spells a global-object alias (#7773, unchanged), and a Script source
also cannot reach the global object's `Symbol` property through its own `this`:

- either the Script's own `this` (top level, or an arrow there) never escapes: it is only the object of a static
  member read or write (`ownThisEscapes`, generalised from a function to a source file). Such a write of `Symbol`
  (`this.Symbol = …`, `delete this.Symbol`, …) is already a binding of the name in `bindingFacts`, so the pristine
  proof refuses it;
- or no write in the program may store or define the key `Symbol` on an object that is no fresh value
  (`programMayWriteMemberKey`, the one new export: the existing `realmMemberFacts` census by key, any key when a
  key is unknown or a computed read may reach a global binding writer).

A sloppy function's `this` is not excluded: on this path a plain call does not bind the global object, it aborts
(C2-D3, `dynamicCurrentThis`), so `var self = this` in acorn's methods does not block the proof. The doc comment
records that binding the global object there (#7503) must extend this proof. Hazards 1 (top-level
`var`/`function Symbol`, `Symbol = …`) stay with `pristineBuiltinGlobal`; nothing is re-walked. The #7773 kernel
(`dynamic-member-keys.ts`, the native Symbol pool, the object kernel, the `typeof` fold) is unchanged.

**Two findings against the acceptance list.**

1. `var it = Symbol.iterator` (the key read as a plain value) is not in #7773's kernel in any goal: the kernel
   handles `typeof Symbol` and a direct `recv[Symbol.iterator]` read or write only, so that probe keeps the refusal
   in Module goal too. A call `recv[Symbol.iterator]()` likewise. Not added here (no second key path).
2. acorn's exact spelling `pp[Symbol.iterator] = function () {…}` at Script top level, `pp` a Script global,
   crashes TypeScript 5.9.3's checker: `getTypeAtLocation` of the assignment or of the function expression throws
   `Cannot read properties of undefined (reading 'flags')` in `getLateBoundSymbol` (the late-bound expando symbol has
   no `parent`). Reproduced with the TypeScript API alone; a Module, a function scope, `P.prototype[Symbol.iterator] =
   …` or a non-function value do not crash. The Prepared path reaches it in `refuseImplicitDynamicFlows` and reports
   an `unexpected-internal-throw` invariant. Before this change the `Symbol` refusal hid it. It needs its own issue.
   Minimal repro, TypeScript API only (`allowJs`, lib esnext, file `test.js`, a Script):
   `function P(){} var pp = P.prototype; pp[Symbol.iterator] = function () { return 1; };` (also
   `var o = {}; o[Symbol.iterator] = function () {};`) then `checker.getTypeAtLocation(<the assignment>)` throws
   `TypeError: Cannot read properties of undefined (reading 'flags')` at `getMembersOfSymbol` ←
   `getLateBoundSymbol` ← `getSymbolOfDeclaration` ← `getSymbolOfNode` ← `getFunctionExpressionParentSymbolOrSymbol`
   (`typescript.js` 5.9.3 lines 62288 / 62298 / 54484). The same text with `export {};` does not crash.

**Tests.** `tests/issue-7713-prepared-script-symbol.test.ts` (13): two Script programs agree with node (acorn's
statement through `P.prototype`, with a non-escaping top-level `this`; an escaping top-level `this` with no write
of `Symbol`), ten hazards keep base's refusal message (top-level `var Symbol`, `function Symbol`, `Symbol = 1`,
`this.Symbol = 1`, `globalThis.Symbol = 1`, a sloppy function's `this.Symbol = 1`, `this[k] = 1`,
`g["Sym" + "bol"] = 1` and `g.Symbol = 1` through an escaped `this`, `eval`), and a sloppy function's plain-call
`this[k] = 1` aborts at run time. On `19f8c9ec` the three admitting tests fail and the ten refusals pass.
`tests/prepared-symbol-property-keys.test.ts` (#7773): 8/8 pass.

**acorn, Script form.** INT tree 15 (acorn-int `ca7bba5a` + #7695 `a627f0c4` + #7704 `55b582c0`) merged with this
branch (`cf5fa49d`, which carries #7773), conflicts resolved in a scratch copy, typecheck clean:
`dogfood:acorn-prepared --form script`, no peels, no longer stops at the `Symbol` refusal; it stops at the
TypeScript crash above, at acorn.mjs line 5438 (`pp[Symbol.iterator] = function() {…}`), as an
`unexpected-internal-throw` invariant in `<module-init>`. The Script form is acorn's dist module minus its export list
(`scriptForm`), not the UMD build, so its top-level `this` is never passed on: the proof holds through the
non-escaping-`this` branch; acorn's unknown-key writes (`options[opt] = …`, `this.context[i] = …`, 24 of them) would
block the by-key branch, which is not needed here.

**Bytes** (2026-12-05, base `19f8c9ec` vs head `cf5fa49d`): `byte-diff-corpus --corpus sample` IDENTICAL (2226
identical binaries, 505 failed on both, 0 differ); `check:prepared-bytes` 805 rows, empty diff.

**Gates.** loc and func budgets against the stack base `19f8c9ec`: OK. Against `origin/main` (`1a5c3c3f`) both
fail on growth this branch inherits from #7812's merge of a newer main (`src/ir/program-source.ts` +11,
`native-strings-basics.ts::emitStrSliceCharHelpers` +79; neither file is touched here). coercion-sites,
oracle-ratchet, dead-exports, compiler-boundaries inventory, import-cycles, typecheck: OK.
