---
id: 7713
title: "Prepared path: the global Symbol and Symbol.iterator keys in Script goal (acorn M1)"
status: done
completed: 2026-12-25
created: 2026-12-05
updated: 2026-12-25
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
   `this` of a sloppy function called without a receiver. As built (after review): the Script's own
   top-level `this` must not escape (`ownThisEscapes` on the source file, the rule `ambientThisMayBeGlobal`
   already applies to sloppy functions on this path); a sloppy function's plain call never binds the global
   object on this path (it aborts at run time), so its `this` is not banned. The first draft excluded these
   by key (no member write of `Symbol` anywhere); that branch had no measured user (acorn's 24 unknown-key
   writes block it, and acorn passes through the receiver branch) and was dropped in review.
3. Dynamic code (`eval`, `Function`) stays excluded, as in #7773.

The Module requirement is then replaced by these Script conditions for Script sources; Module sources keep
#7773's rule. No defensive branch for a case the proof already excludes.

**Reuses:** #7773's kernel and predicate; the pristine-global proof; `ownThisEscapes`. **Removes:**
nothing duplicated; the Module-only clause becomes one goal-dependent condition in the same predicate.

**Code-quality acceptance (as built):** the Script rule is one goal-dependent condition in #7773's
predicate (`programIsolatesSymbol`), reusing `ownThisEscapes` and one goal rule (`planSourceGoal`); #7713
adds no module of its own (`dynamic-member-keys.ts` is #7773's); no copy of #7773's key or access paths;
budgets hold without a grant.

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
also cannot reach the global object's `Symbol` property through its own `this`: the Script's own `this` (top level,
an arrow there, or a nested function's or class's computed name or `extends` clause) never escapes. It is only the
object of a static member read or write (`ownThisEscapes`, generalised from a function to a source file). Such a
write of `Symbol` (`this.Symbol = …`, `delete this.Symbol`, …) is already a binding of the name in `bindingFacts`, so
the pristine proof refuses it. (The first version also admitted an escaping `this` when no write could store the key
`Symbol`; review removed that branch, see "Review fixes".)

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

**Tests (first version, see "Review fixes").** `tests/issue-7713-prepared-script-symbol.test.ts` (13): two Script programs agree with node (acorn's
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

**Bytes (first version)** (2026-12-05, base `19f8c9ec` vs head `cf5fa49d`): `byte-diff-corpus --corpus sample` IDENTICAL (2226
identical binaries, 505 failed on both, 0 differ); `check:prepared-bytes` 805 rows, empty diff.

**Gates.** loc and func budgets against the stack base `19f8c9ec`: OK. Against `origin/main` (`1a5c3c3f`) both
fail on growth this branch inherits from #7812's merge of a newer main (`src/ir/program-source.ts` +11,
`native-strings-basics.ts::emitStrSliceCharHelpers` +79; neither file is touched here). coercion-sites,
oracle-ratchet, dead-exports, compiler-boundaries inventory, import-cycles, typecheck: OK.

### Review fixes

Adversarial review of `b2b4a981` (five findings). All resolved on this branch:

1. **A second "global object escapes through `this`" census.** The existing census, `sourceMayWriteGlobalObject`
   (`src/shared/intrinsic-prototype-writes.ts`, composed by `builtinGlobalFacts.absent` with
   `sourceMayWriteBindingUnseen(file, name, { memberWritesOnly })`), cannot answer this question, so it is not
   reused. It counts every `this` in the file, in every function, as the global object, because a sloppy plain
   call makes it one on the lanes it serves. Its inert-use rule is sound only because of that file-wide count: it
   lets `this.m()` pass because `m`'s own `this` is counted too. On this path a sloppy plain call aborts instead
   (C2-D3), so only the Script's own `this` is the global object, and the rule for it must treat a member call as
   an escape: that is `ownThisEscapes` (#7363 A4), the rule `ambientThisMayBeGlobal` already applies to sloppy
   functions on this path. So the two definitions differ in scope on purpose; the change reuses the IR's own one
   for one more scope (the source file) and adds none. Measured on acorn's Script form (dist `acorn.mjs` minus its
   export list, 2026-12-05): `sourceMayWriteGlobalObject` true, `sourceMayWriteUnspelledMember` true,
   `sourceMayWriteBindingUnseen("Symbol", memberWritesOnly)` true (reflective names), `ownThisEscapes(file)`
   false. acorn has no top-level `this`, so it still qualifies. The doc comment on `programIsolatesSymbol` states
   why the census is not used.
2. **By-key branch dropped.** `|| !mayWriteKey("Symbol")` and the export `programMayWriteMemberKey` are removed
   (`builtin-global-binding.ts` is back to its base). Its one test row (an escaping `var g = this` with no `Symbol`
   write) is now a refusal row.
3. **Outer `this` in a nested function's or class's evaluated parts.** `forEachOwnThis`
   (`src/shared/body-references-own-this.ts`) now descends from a nested function or class into the parts its
   enclosing code evaluates (`enclosingScopeParts`): a method's or accessor's computed name, a class's heritage
   clause and its members' computed names. The root node keeps its old behaviour. This also corrects
   `bodyReferencesOwnThis` for such shapes (`function f() { return { [this.k]() {} }; }`); the sample corpus has
   none (bytes identical). Tests: five Script programs that leak `this` that way stay refused (today by unrelated
   refusals: a computed key or class definition no Prepared body lowers), and unit tests call `ownThisEscapes` and
   `bodyReferencesOwnThis` on those shapes directly, so the gap is covered without them.
4. **Inherited accessor receiving the global object.** Refusing a program that may install an accessor on
   `Object.prototype` would reuse `sourceMayPatchPrototype(file, "Object")`/`sourceNamesReflectiveRoute`, but both
   are true on acorn (`var ref = Object.prototype`; the string `"__proto__"`), so it would refuse acorn. The second
   run-time condition is stated in the doc comment next to the #7503 one: a member access on the Script global
   object aborts (`builtins:findOwn`) instead of looking the key up, so an inherited accessor never runs with it as
   receiver; lifting it must extend the proof. A test pins it: the getter that writes `this[k]` is admitted and
   aborts at run time, where node returns.
5. **Nits.** The Script/Module test reuses the goal rule of `planTopLevelThis`: that rule is now
   `planSourceGoal` (`src/ir/this-binding.ts`), and `planTopLevelThis` takes it as its argument, so both ask the
   same plan (`tests/issue-7609-module-top-level-this.test.ts` follows the signature). A markerless non-entry
   startup source is "undetermined" there and is treated as a Script. The `ownThisEscapes` doc comment is
   rewrapped.

**Tests** (2026-12-05): `tests/issue-7713-prepared-script-symbol.test.ts` 28/28 (acorn shape agrees with node;
11 refusal rows; 5 nested-name refusals; 9 census unit tests; 2 run-time aborts);
`tests/prepared-symbol-property-keys.test.ts` 8/8; `tests/issue-7609-module-top-level-this.test.ts` 12/12.

**Bytes** (2026-12-05, base `b2b4a981` vs this commit): `byte-diff-corpus --corpus sample` IDENTICAL (2226
identical binaries, 505 failed on both, 0 differ); `check:prepared-bytes` 805 rows, empty diff.

**Gates.** loc and func budgets against `origin` merge-base and `19f8c9ec`, coercion-sites, oracle-ratchet,
dead-exports, compiler-boundaries inventory, import-cycles, typecheck: OK.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `2c1b96717a` (2026-12-05).
