---
id: 7672
title: "Prepared IR path: `var Math;` at script level makes `Math.exp(1)` throw where node answers"
status: done
sprint: current
created: 2026-11-29
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7666, 7566, 8729]
---

# #7672 — a bare `var Math;` breaks later `Math.*` calls

## Problem
`var Math; var g = function(){ return 1 }; … Math.exp(1)` throws on the Prepared path; node answers `Math.exp(1)` (a `var` declaration without initializer does not change an existing global binding). The same happens for `Math.abs`. Behaviour is identical before and after #7666, so it is main's script-scope rule for a bare `var` of a standard global. Found by the #7666 review (2026-11-28).

## Acceptance
- A `var X;` without initializer for a standard global `X` (`Math`, `Object`, `Array`, `Function`, `String`, `Number`, `Boolean`, `Error`) leaves the global's value in place: member calls answer as node.
- `var Math = …` (with initializer) still counts as a replacement (never the built-in afterwards).
- Programs without such a declaration are byte-identical to main.

Widened on 2026-12-23: the global functions (`parseInt`, `parseFloat`, `isNaN`, `isFinite`, `escape`, the four URI
functions) read as `undefined` after such a `var`, without a message.

## Implementation Plan

`var X;` of a name the global object already has makes no binding (CreateGlobalVarBinding, §9.1.1.4.17) and stores
nothing when it runs. So the Prepared path gives it no variable, and the name stays the realm's.

- New `src/ir/realm/valueless-global-vars.ts` answers which declarators those are, once per program, beside
  `script-var-properties.ts`: a `var X;` in the global scope of the entry Script (a block or a `for (;;)` head
  included), whose name no other declaration binds there and no code writes. `source-dynamic-contracts.ts` asks it
  where the source goal is known, so a module's `var` is never one.
- The set goes to the places that decide what a declaration binds: the pristine rule (`builtin-global-binding.ts`),
  the startup plan, the storage plan and the resolver. No source text is rewritten.
- Everything else keeps its rule: a second declaration with a value, a loop head, a pattern or a write leaves the
  refusal by name (`scriptVarOfRealmGlobal`) or the name's own variable in place. Both ask `isValuelessGlobalVar`
  (`var-declaration-lists.ts`) what a `var X;` of the global scope is.
- One list of the realm's global names: `realmOwnsGlobal` and `globalObjectEnumeration` read the same set.

Rejected: a variable that starts with the realm's value. Every `Math.abs(x)` would become a call through a variable,
where the known global is folded today. It stays the way for names the program writes (#8729).
Rejected after review: taking the declarator out of the source text. It lost syntax errors and answered wrongly where
another `var` of the name had a value.

Quality criterion: one predicate, one place; `from-ast.ts` stays unchanged.

## Result (2026-12-23, base main 36388b7e14)

90 programs against node on both trees, among them every program of the review:

| main | now | programs |
| --- | --- | ---: |
| as node | as node | 13 |
| refused | as node | 21 |
| wrong answer | as node | 2 |
| wrong answer | refused | 1 |
| refused | stops at a run-time abort | 4 |
| stops at a run-time abort | refused | 1 |
| refused | refused | 46 |

The remaining two are a module's own `var` (undefined on both, as it should be) and `var toString;`, where only the
probe's fresh `vm` context differs: in node's own realm the answer is `undefined`, as here. No program agrees with node only on main. The four
aborts reach the global object as a value (`Object.defineProperty(this, "Math", …)`) and stop on main without the `var`
too. The second review found 47 programs that went from the refusal by name to such an abort, for example
`var Math; print(Math === this.Math);`; 43 of the 45 it compared abort on main without the `var` as well.

test262 holds four files with such a `var`. The three in `language/types` did not compile in the full run of main
e5731fa4c2 and pass now; the fourth, in `staging`, still passes. On main d92547eaee merged in,
`scripts/prepared-byte-identity.mts` gives main's bytes for all 805 programs. `var parseInt; for (var k in this) {}` is
answered now, where it stopped at an abort.

## Limits

- `var parseInt; parseInt("7"); parseInt = f;` still reads `undefined` before the assignment (#8729).
- `var Math; Math = v;` is still refused by name.
- `var undefined;` works; with a value or a write (`undefined = 5`) it is still refused.
- A program of several startup scripts keeps the refusal.
