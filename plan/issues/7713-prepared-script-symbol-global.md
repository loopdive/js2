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
