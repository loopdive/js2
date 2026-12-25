---
id: 9018
title: "IR: a declared type is a hint, so a program with a wrong one does what its JavaScript does"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: type-annotations
es_edition: multi
goal: ir-full-coverage
related: [8930, 8953, 8886, 8968, 9065]
assignee: "ttraenkler/claude-number-types"
origin: "Project lead, 2026-12-24, on a TypeScript type that is wrong at run time: behave like JavaScript"
---

# #9018 — `function f(x: number)` called with a string stops the program

## Problem

TypeScript does not check its types at run time, and `any`, assertions, elements past the end of an array and data from
outside get past them. The Prepared path relies on them. Measured on 2026-12-24 (main b7fa810dc, both backends):

- `f("5" as any)` with `x: number`, a `number` variable or result that holds something else, and an array element past
  the end in a `number` variable stop with `unreachable`.
- A parameter whose type is an interface, an array or a class, a typed method, a type parameter and a typed callback are
  refused at compile time.

The same 15 programs without their types all answer what Node answers.

## Implementation Plan

A TypeScript file is compiled as the JavaScript file TypeScript would emit for it.

- `src/checker/type-hints.ts` (new) takes everything that is only a type out of a fresh parse, before a program binds it.
  It builds the program that `withFixedWidthTypes` built, so that function goes; `fixed-width-types.ts` only plans its
  edits.
- The imports and exports tsc leaves out go too. #8828 has the rule already (`module-requests.ts`), which moves from
  `src/ir/modules/` to `src/shared/` because the checker asks it as well.
- `src/checker/host-functions.ts` (new): the types of the functions the entry module exports are the interface the host
  calls. A function of numbers and Booleans gets a typed entry for the host,
  `function f$host(x: number): number { return +f(+x); }`, exported as `f`. Other exported functions keep their types.
- Kept as well: the conversions of fixed-width number types (#8930).
- The nodes get the flag of a JavaScript file. The IR has the rules for such declarations already, for example for
  `let x;` that gets its value later.
- Diagnostics still come from the program as written.
- The results of recursive functions, which the checker calls `any`, come from the proof of #9065 (`provenTypes`).

Acceptance: programs with wrong types answer what Node answers, on both backends; the programs that compile today still
do; numeric programs are as fast as with trusted types. Quality: one place builds the edited program, and no IR change.

## Result

Best of 40 runs on a noisy cloud VM, 2026-12-24, wasm-opt O3, standalone / linear:

| program | types relied on (before) | types are hints |
| --- | --- | --- |
| `fib(25)` | 0.64 / 0.58 ms, 101 B | 0.52 / 0.52 ms, 101 B |
| Ackermann | 0.011 / 0.012 ms, 162 B | 0.011 / 0.010 ms, 162 B |
| counting in a module variable | 0.049 / 0.038 ms, 144 B | 0.049 / 0.049 ms, 144 B |
| `isEven` and `isOdd` that call each other | 0.083 / 0.083 ms, 146 B | 0.065 / 0.067 ms, 325 / 3,157 B |
| hash of a `string` parameter | 0.45 / 0.62 ms, 522 / 12,571 B | 0.56 / 0.79 ms, 13,549 / 37,551 B |

The typed B-tree of #8953 was refused and now runs. The last two rows were measured before #9065, which proves strings
inside one file: the string hash is 522 bytes again on standalone.

An option that believes declared types of fields, methods and strings (id 9019, PR 8982) was built, reviewed and dropped
on 2026-12-25 by the project lead: with #9065 it made no program faster, and legal TypeScript could silently give wrong
results. It saved 17 kB in some class modules. The branch `claude/ir-trust-types` has the code and the measurements.

45 test cases expected the compile error of a wrong type, or of a type the path did not know. They now expect what
JavaScript answers.

A review with fresh context found three kinds of programs that the first version broke, each now with tests: imports
that are only used as types ran their module, an exported function stopped at a value from a closure or a Boolean
helper, and a recursive function stopped where it answers a variable that a nested function writes. The older tests
found one more: an exported function lost its number type because another module had a function of its name.

Not covered:

- The result of a closure in a variable has no number proof yet: `const h = (x: number): number => x * 2` answers a
  dynamic value.
- An exported function that is generic, that has a string, an object, an optional or a default parameter, or that
  comes from another module, keeps its types inside the program as well. A wrong argument from there still stops the program.
- Enums, namespaces and parameter properties are refused as before.
