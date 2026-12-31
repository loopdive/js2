---
id: 9588
title: "Another realm in a small program, a var of a name read off it, and Date.prototype as an operand"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: spec-completeness
related: [8781, 8679, 8903, 9436]
---

# #9588: realms and `Date.prototype` in small programs

## Problem

A review of the merge of #8897, #8903, #9214 and #9215 with main ran small programs without the Test262 prelude. Three of
them fail on main 42e7ee0bfd too:

| Program | Before |
|---|---|
| `var other = __js2wasm_create_realm(); other.Map;` | the compiler crashes: `unknown intrinsic alias` (`%GlobalObject%`) |
| `var Map = 5; other.Map; this.Map` | wrong answer: the built-in, not 5 |
| `Date.prototype.toString = f; Date.prototype + 1` | wrong answer: the number hint |

## Implementation Plan

1. `native-realm-requirements.ts`: a program that calls the entry of another realm holds its own global object, which the
   entry answers a copy of. Test262's prelude names `globalThis`, so no test262 file showed it.
2. The refusal of a `var` that binds a global of the realm also counts the names that the source reads both off another
   realm's global object and off its own (`GlobalNamesByKey.contested`). It moves out of `source-dynamic-contracts.ts` into `src/ir/realm/var-of-realm-global.ts`,
   next to the early reads it asks, and takes the scripts instead of the rule that finds them.
3. `dynamic-value-chains.ts`: the hint is "string" for `Date.prototype` itself too.

Acceptance: `tests/issue-9588-realm-of-a-small-program.test.ts` agrees with Node; `source-dynamic-contracts.ts` gets shorter.

## Left

- `new other.Date(0) + 1` where both realms' `Date.prototype` have methods of their own: the hint asks this realm's only.
- `var Map = 5` with `other.Map` and a key composed at run time (`this["Ma" + "p"]`): the built-in.
- A Script's `function Set() {}` with `other.Set` in the same program: `this.Set` answers the built-in.
