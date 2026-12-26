---
id: 9554
title: "IR: js2's own flow types the values of JavaScript files, not TypeScript"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
language_feature: types
es_edition: multi
goal: ir-full-coverage
related: [9382, 4218, 4410, 4411]
depends_on: [9382]
assignee: "ttraenkler/claude-drop-typescript"
origin: "Project lead, 2026-12-25: drop the `typescript` dependency, in five steps. This is the second."
---

# #9554 — js2's own flow types the values of JavaScript files, not TypeScript

## Problem

The Prepared path hands TypeScript's checker to every analysis, also for files without a type annotation. It asks two
kinds of question: which declaration a name means, and which type a value has. Only the first has an exact answer in
JavaScript. The second is inference, which js2 does itself (`src/ir/analysis/object-flow`).

## Measured (2026-12-25, head fab4ca5e1, Node 22)

Programs are those of `tests/fixtures/prepared-proving-programs.json`.

| Trial | Result |
| --- | --- |
| Names found over the tables of TypeScript's binder (`locals`, `symbol`), no checker, every third program | same symbol as the checker in all of about 10,300 lookups; member, label and export names were not tried |
| No type from the checker: only literals, `undefined`, `typeof` and templates have one, every fifth program, `.js` only | 101 of 103 programs compile, as with the checker, none with an aborted function |
| The answers of 96 small programs with that trial, on both backends together | as without it |
| Size of the 103 modules together | 302 kB with the checker, 443 kB without; 6 modules make up the difference |

The six grow because `y = y + 1` of a module variable is a sum of unknown values without a type, so the module gets
the code that joins texts. js2's own flow knows that it is a number. A second trial let `knownTypes` answer for
expressions, declarations and results where the checker's type was asked, on two fifths of the `.js` programs:

| | With the checker | Own flow |
| --- | --- | --- |
| Programs that compile | 204 of 206 | the same 204 |
| Programs with an aborted function | 0 | 1: a call of a parameter in a program without function values |
| Same bytes | | 173 of 206 |
| Size of all modules | 583 kB | 602 kB, all but 1 kB of it in one program (`var r` that starts as `undefined`) |

## Implementation Plan

| Change | Where |
| --- | --- |
| The checker for a graph's JavaScript files: names, annotations and the library from TypeScript, values from the flow, everything else `any` | `src/checker/flow-checker.ts` (new) |
| What the flow finds, as one primitive type or as an object | `src/ir/functions/found-types.ts` (new), over `knownTypes`; the interface in `src/shared/found-types.ts` (new) |
| The flow reaches the checker as an option, like `provenTypes`, so `src/checker` does not import `src/ir` | `AnalyzeOptions.findTypes`, given by `standaloneSourceAnalysis` |
| A file whose flow takes over two million calls has no known values, instead of a compile that does not end | `knownTypesInTime` in `known-types.ts`, for `provenTypes`, too |
| The flow that `provenTypes` ran over a file of its own is used again | the `flows` it fills |
| A result that the flow knows as a number and the propagation does not is an `f64` | `propagatedResult` in `source-dynamic-contracts.ts` |
| `n += null` with a number `n`, refused before where the checker typed `n` as well | `lowerForToNumber` in `from-ast.ts`, which the prefix operators share |

The flow looks at one file. What it gets from another module is unknown to it, except for a call of an imported function,
which asks the flow of that file.

TypeScript answers `number` for the element of an array of numbers, and for a variable with a number as its initializer,
whatever is stored later. The flow adds `undefined` where an element may miss, a `var` is read early or `undefined` is
stored. Every user of these answers already asks for that itself, so `found-types.ts` leaves `undefined` out there.

### Acceptance criteria

- The `.js` programs of the corpus compile as before, and no module grows by more than 5 %.
- The speed programs are as fast as before.
- The merge queue's test262 editions lose nothing.
- Code quality: no analysis learns which checker it asks.

## Result

Measured on 2026-12-25 against the base fab4ca5e1:

- `tests/issue-9554-javascript-without-inference.test.ts` compiles 7 programs on both backends with a checker that throws
  when it is asked for the type of a value, a variable or a result in a JavaScript file.
- Of the 529 `.js` programs of the corpus the same 523 compile, 453 to the same bytes. The others differ by -6 to +35
  bytes, all modules together by +0.1 %. The `.ts` programs have the same bytes.
- 8 speed programs (Fibonacci, Mandelbrot, sieve, n-body, trees, strings, closures, maps) have the same bytes.
- Acorn with a driver: 2,095,321 bytes (2,095,358 before), parses as fast. It compiles in 38.6 s instead of 33.6 s,
  because the flow runs over Acorn's module, which it did not before. A program in one file runs it once, as before.
- 236 small programs answer as before. Three did not at first: `n += null`, and results only the flow knows (above).
- 497 test262 files that passed before, chosen at random without Temporal, Intl and staging: 496 pass, one needs a newer
  Node than the 22 it ran on.

- A review with fresh context ran 145 more programs and found no wrong answer. It found that programs with array patterns
  grew by 10 to 13 kB, because the flow's answer "an object" was dropped; they now have the size of the base.

Measured again on 2026-12-26 with main c1943e2d2f as the base (the 529 programs also with 21ceba4b19, the same result):

- The same of the 529 `.js` programs compile, 445 to the same bytes, the others -4 to +35 bytes, all together +0.14 %. The
  8 speed programs have the same bytes. Of 256 small programs three that aborted now run, the others answer as before.
- Twelve files of npm packages (immer, preact, redux, hono, underscore, marked and others) with a driver: the same result,
  ten with the same bytes or the same refusal, marked +180 and hono +9 bytes.
- Acorn with a driver: 2,130,626 bytes (2,130,661 before).
- 792 files of npm packages analysed on their own: the longest flow takes 722,056 calls (two seconds). That is where the
  limit of two million comes from.
- The queue's speed check: Acorn 1.03 (WasmGC) and 1.00 (linear), crypto 1.02 times as long, five programs the same code.
- A second review with fresh context ran about 80 programs, most in several modules or with `guardKeys`. It found two losses,
  both fixed with tests: iterating `new String("ab")` trapped, and a recursive function of another module that answers a
  text was refused.

### Correction (2026-12-26)

On main, a function that returns what a function value answers (`function o() { const i = () => new Date(); return i(); }`)
was refused. Two causes in `flow-checker.ts`:

- A call of a function whose every call is known hands its result over as a number or as a value of any type
  (`known-closures.ts`), but got the flow's narrower type.
- For a type that the compiler declared itself, it asked the checker about the type's node, which has no text. The checker
  answers that with its error type.

Tests: eight kinds of values through five kinds of such calls on both backends. Outside the tests, 21 ways to return a value
with 17 values each, and 12 with 14 values each, do the same as before this issue (c1943e2d2f).

## Not done

- The signature of a call of a built-in's method (`list.map(f)`) still comes from TypeScript, and so does what a TypeScript
  file reads from a JavaScript module.
- TypeScript's diagnostics for a JavaScript file still refuse some programs (`var x = 1; function x() {}`).
- Names still come from the checker. The first trial above shows that the binder's tables suffice; that is the next change.
- The types of built-ins come from the library files until a table replaces them.
- TypeScript files keep their checker: their annotations are hints that the third step reads from the text.
