---
id: 10730
title: "The typed arrays of a script are slow: no variable of a script counts as a constant"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: performance
sprint: current
horizon: s
es_edition: ES5
assignee: ttraenkler/claude
related: [8886, 9417, 9592, 7712]
---

# #10730: The variables of a script are constants too

## Problem

`var N = 200; var a = new Float64Array(N * N);` has a fixed length and a fixed place in memory in a file with `export`.
In the same file without it, a script, each access checks for a missing array and for the index. A native build takes
9.9 ms for the matrices of the Rust comparison as a script and 1.55 ms as a module (main 197d93b84a, 2026-12-31).

`isInitializedInModule` refuses every script, because its variables are properties of the global object.

## Implementation Plan

- `initializedVariables(checker, sources, moduleExports?)` in `module-binding-script-var.ts` takes the place of
  `isInitializedInModule`. It also takes a variable of the program's only script, if no source can reach the binding by
  another way than its name. That question exists for a script's functions (#9417): it moves from `calls-in-sight.ts` to
  `program-parts.ts` as `mayReachScriptBinding`, and both use it. A function in a block (Annex B) stores without a write
  of an identifier, which `annexBWritesScriptBinding` knows.
- The object flow has no types in a function that nothing runs, so a key there counted as one that may name a prototype,
  and the arrays of the whole program lost `fill` and `length`. A module drops such a function before; a script keeps it
  with an empty body (#9943). `RealmNeeds.isDeadCode` says so, and such code neither hands a prototype on nor uses an
  array.

Acceptance: the script is as fast as the module; a script that reaches a variable through `this`, `globalThis`, `eval` or
a function in a block prints what Node prints; one question for functions and variables.

## Results

Native build, Xeon cloud box, clang 18, 2026-12-31, best run in ms:

| | main | after | the same as a module |
| --- | --- | --- | --- |
| matrices | 9.9 | 1.55 | 1.55 |
| sieve | 3.9 | 3.0 | 3.0 |

`check:speed` compiles its eight programs to the same code. 160 random scripts with typed arrays, dead functions and
routes through the global object print on both backends what Node prints.

## Review

An agent with fresh context ran 180 scripts on both backends against Node and main and found two faults, both fixed here
and tested: `this.valueOf()[key]` reached a constant variable (the question of #9417 had left that open, for functions
too), and an array in a `var` with the name of a function was refused. It found no fault of the code that nothing runs.
On its word the rule for keys in such code stands in one place (`harmlessKeys`), `initializerKeepers` has the shape of
`initializedVariables`, and no function crosses the size limit.
