---
id: 8721
title: "A dynamic element of a spread literal goes unchecked into a parameter typed number on the Prepared path"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: ir
language_feature: spread
goal: ir-full-coverage
related: [8532, 8622]
---

# #8721 -- a dynamic element of a spread literal goes unchecked into a typed parameter

## Problem

```js
function f(a: number, b: number) { return a + b; }
f(...[k, 1]); // k is dynamic and holds "7"
```

answers 8 on the standalone Prepared path, where node answers "71". `f(k, 1)` ends in the named abort "a dynamic value
flows into number without a conversion", and the spread should do the same. The answer is wrong on main since #8622.

## Cause

The flow rule (`refuseImplicitDynamicFlows`, `src/ir/dynamic/source-dynamic-contracts.ts`) checks a dynamic value where
it reaches a typed place. #8622 passes an element of an array literal on to the place the literal flows into, since the
realm's array holds carriers. In `f(...[k, 1])` no array is made: the elements are the call's arguments. The literal
itself, as a spread's operand, has no contextual type, so nothing is checked.

## Implementation Plan

On top of #8532, which lists a call's arguments with the elements of a literal in the place of their spread
(`countedArguments`, `src/ir/functions/counted-arguments.ts`) and asks that list for the parameter in `landsInCarrier`.
On main alone the fix would need a second such list.

- `passedOn` does not pass on an element of a literal that a counted call spreads.
- Such an element is an argument: the flow is checked against the type of its parameter (a rest parameter's element
  type), and `landsInCarrier` finds the parameter from the call that holds the spread. An argument beyond the
  parameters, or one of a call that is no source function's, has no typed place, as before.

Acceptance criteria:

1. The program above aborts by the same name as `f(k, 1)`; with an unannotated or `any` parameter it agrees with node.
2. `Math.max(...[k])`, `o.m(...[k])`, `[...[k]]` and `g(...[k])` with `function g(...xs)` answer as before.
3. Quality: one place decides which call takes a value as its argument, for a plain and a spread one.
