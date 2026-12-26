---
id: 9591
title: "Functions called by name have typed bodies, and lists are known without a class"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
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
- `sealed-named-calls.ts` (new): a function that declares a type keeps its ordinary body, since the linker of isolated
  files replaces such functions by imports of that type. Strict code gives up its frame for a call that it returns, which needs one form of the
  result on both sides. A function that ends in the call of one without a typed body keeps its ordinary body.
- `sealed-callables.ts`: `export` and `default` say nothing of a function's body.
- `sealed-program.ts`: a list literal is a reason for the analysis, and proven arrays are a result without a
  constructor. `sealedShapes` gets the unit that owns its common classes. The analysis of a large program without a
  class ends as soon as every list is given out.
- Acceptance: same answers as the JS engine on both backends; Octane and Acorn no slower; no second mechanism for typed
  results.

## Result

2026-12-26, against 3c6616a29b on the same machine (Node 22, 4 cores, `wasm-opt -O3`):

- A read of a list element from another file, `.tmp/v.mts`: WasmGC 7 to 10 ns before, 2.0 after; linear memory 10.5
  before, 2.6 after. The loop reaches the elements without a call; calls are left only for an index outside the list.
- `check:speed`: same code for Acorn on both backends; Octane between 1.05 times as fast and 1.02 times as long (noise).
- test262: 359 files on the IR path, 358 pass before and after, the same ones.
- 240 random programs of lists and functions, and 22 of several modules, answer as before; the review ran 900 more.
- A program of 50 to 150 lists and as many functions compiles about twice as long as before (review, 1.5 s to 2.9 s for
  50), since each function has a typed body beside its entry. he.js, neo-async and lodash core do not.
- The review found three programs that broke: a return behind a `return`, an index that throws, and strict tail calls
  between a function with a typed body and one without. All are fixed and in the tests.

## Not done

- A list that the program hands out, or uses otherwise than by index, `length`, `push` and `pop`, stays as it is.
- No typed body: a function with default or rest parameters, inside another function, in a `const` or `let`, an arrow
  function, one that reads `arguments`, an async function, a generator.
- A chain of 300 functions that each only call the next one takes the analysis 200 rounds (2 s), which then gives up.
