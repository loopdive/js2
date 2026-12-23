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

`var X;` of a name the global object already has declares nothing (CreateGlobalVarBinding, §9.1.1.4.17). So the front
door of the Prepared path takes the declarator out, and no later stage needs to know about it.

- New `src/test262/prepared-valueless-global-vars.ts`, beside the dead-binding elision and in its shape: it decides on
  the parsed sources, blanks at the same length, and only a changed graph is analyzed again.
- Which names: `realmOwnsGlobal` in `builtin-prototype-keys.ts`, from the realm catalog and the shared table of language
  globals. No list of its own. Host and test262 names (`self`, `print`) are not in it.
- Only the global scope of a Script: not a function body, a class static block, a namespace or a module.
- A name that is assigned anywhere, or bound by a function, class, lexical or `catch` declaration, keeps its `var`.
- Reuse: one `blankPreservingLines` (`src/shared/blank-source.ts`) replaces two copies and the elision's inline loop.

Rejected: letting the name's own variable start with the realm's function. The slot has no place for a start expression,
and the name would still count as the program's, so `Math.exp(0)` would be a call by value.

Quality criterion: one predicate, one place; `from-ast.ts` and the binding resolver stay unchanged.

## Result (2026-12-23, base main 39e4cc268c)

| program | main | now |
| --- | --- | --- |
| `var X;`, then a use, for `Math`, `Object`, `Array`, `Function`, `String`, `Boolean`, `Error`, `Map` | refused by name | as node |
| `var encodeURI; typeof encodeURI` | a wrong answer | what the program without the `var` does |
| `var parseInt; parseInt("7")` | `undefined` called, or refused | as node |
| `var parseInt; var parseInt = f;` | refused | as node |
| `var parseInt; parseInt = f;` | as node | the same |

45 probes against node on both trees: 8 agree on main and now, 14 only now, none only on main, 23 on neither. The 23
are refusals and aborts of other gaps (`eval` text, a global object write, `typeof parseInt`); for 11 of them the same
program without the `var` was run on main and gives the same outcome. test262 holds four files with such a `var`; the three in
`language/types` did not compile in the full run of main e5731fa4c2 and pass now, the fourth, in `staging`, passes.

`scripts/prepared-byte-identity.mts`: all 805 outcomes are main's.

## Limits

- `var parseInt; parseInt("7"); parseInt = f;` still reads `undefined` before the assignment (#8729).
- `var Math; Math = v;` is still refused by name.
- An `eval` text's own `var X;` keeps today's rules.
