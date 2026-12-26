---
id: 9591
title: "Functions called by name have typed bodies, and lists are known without a class"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
goal: performance
related: [9045, 9115, 9151, 9165, 9512, 9530]
---

# #9591: functions called by name have typed bodies, and lists are known without a class

## Problem

`export function amountAt(i) { return amounts[i]; }` over an ordinary list costs 7 to 10 ns a read from another file, a
`Float64Array` 3 ns. Two causes, both measured on 3c6616a29b with `.tmp/v.mts` (Node 22, `wasm-opt -O3`):

- What the object-flow analysis knows of lists (#9115) is only asked for in a program with a `new` of its own classes
  (`mayHaveSealed`, and `sealedProgramFacts` gives nothing without a sealed constructor).
- A read that may miss gives a number or undefined. The slots for that (`optional-f64`) exist, but a function called by
  its plain name gives a boxed value, since `sealed-invocations.ts` looks at member calls only.

## Implementation Plan

- `sealed-invocations.ts`: `formOf` takes a plain name too. All else exists: `steadyCall` asks whether the name always
  means one function, `sealed-calls.ts` has the typed body and its call. This holds in a program with a proven list or a
  sealed constructor: without either there is no analysis.
- `sealed-tail-calls.ts` (new): strict code gives up its frame for a call that it returns, which needs one form of the
  result on both sides. A function that ends in the call of one without a typed body keeps its ordinary body.
- `sealed-callables.ts`: `export` and `default` say nothing of a function's body.
- `sealed-program.ts`: a list literal is a reason for the analysis, and proven arrays are a result without a
  constructor. `sealedShapes` gets the unit that owns its common classes. The analysis of a large program without a
  class ends as soon as every list is given out.
- Acceptance: same answers as the JS engine on both backends; Octane and Acorn no slower; no second mechanism for typed
  results.

## Result

@RESULT@

## Not done

- A list that the program hands out, or uses otherwise than by index, `length`, `push` and `pop`, stays as it is.
- No typed body: a function with default or rest parameters, inside another function, in a `const` or `let`, an arrow
  function, one that reads `arguments`, an async function, a generator.
- A chain of 300 functions that each only call the next one takes the analysis 200 rounds (2 s), which then gives up.
