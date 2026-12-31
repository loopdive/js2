---
id: 10164
title: "After typeof x === 'string', the object flow knows that x is a string"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: proven-types
goal: performance
related: [8869, 9065, 9067, 10137]
---

# After typeof x === "string", the object flow knows that x is a string

## Problem

The object flow (`src/ir/analysis/object-flow`) gives a name one value for all of its reads. What a test says about it is
lost: with `typeof x === "string" ? sum(x) : 0`, the parameter of `sum` stays unknown if `x` is, say, a part of what
`JSON.parse` gives. The audit of #9067 loses it, too: it takes each `text.indexOf(…)` on a tested text for a call of an
unknown function. That is what keeps the console library, which begins with `typeof value === "string"`, from a proof
that it changes nothing (#10137).

Measured on 2026-12-27 (main a1cd73b90, Node 25.9, `--target wasi -O`): ten sums over a text of 540,000 characters from
`JSON.parse`, through a tested argument, take 82 ms, and 4 ms where the function that tests has the loop itself.

## Implementation Plan

- `src/ir/analysis/object-flow/tested-names.ts` (new): which tests have run before a read. `if`, `?:`, `&&`, `||`,
  `while`, `for`, the clauses of a `switch`, and an `if` before it in the same block that ends in a jump. A test counts
  only if no store can run between it and the read. So either nothing ever stores in the variable, or it belongs to the
  code that tests and reads it, and all stores are outside the part that the test decides on.
- `src/ir/analysis/object-flow/conditions.ts`: what a condition says of a value, next to `decided`, which asks the
  opposite.
- `Names.tested` puts the two together. It says nothing of names that unseen code can reach (`with`, `eval`, `arguments`,
  the global object), nor of a caught error, in which a `var` of the same name stores. A test does not count for a
  variable that is declared behind it, because that is another one of the same name.
- Not in this step: tests for null or truth, `Array.isArray`, `instanceof`, and properties (`typeof x.y`).
- Quality: no second analysis, a read asks for a narrower value; no new parameter on the way.
- Acceptance: every claim holds when the program runs (`checkClaims`), for each form and for programs made to mislead it.

## Result

The same program takes 3 to 6 ms. Of 24 npm packages with their sample calls, 22 compile to the same bytes, and 2 get a
little smaller (`fraction.js`, `dot-prop`): their calls pass values that were known before. The gain is for programs
that read their data, and for the proof of the console library.

`checkClaims` ran 18 npm packages: no claim is wrong that was right before (`kind-of` and `picomatch` have the same wrong
ones as on main, about the CommonJS wrapper of the bundler). The analysis takes as long as before (Acorn 2.5 against
2.6 s, `yaml` 4.6 against 4.8 s, `marked` 1.55 against 1.5 s).
