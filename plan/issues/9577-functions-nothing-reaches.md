---
id: 9577
title: "Functions of a package that nothing calls are compiled, and their calls make the called ones slower"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: modules
goal: performance
related: [3418, 7354, 9065, 9367]
---
# #9577 — Functions that nothing reaches

## Problem

A program that calls one function of `cookie` compiles all of them. The others never run, but:

- Their calls count for the types the program proves. `parseSetCookie` passes a value of no known type to `valueSlice`,
  so `parseCookie`, the function in use, compares and adds numbers the general way.
- Their code pulls in runtime functions (regular expressions, dates).

Taking the four unused functions out of the source by hand makes `parseCookie` 1.5 times faster and the program half as
large (WasmGC, main 52fd9a9e8, 2026-12-25).

By doing so a second fault showed: `let i = 0; i = s.indexOf("b")` in a function whose parameter `s` is a string
(annotated, or proven since #9065) was refused, and the function trapped when it ran.

## Implementation Plan

- `src/compiler/unreached-declarations.ts`, a pass of its own over the parsed modules: follow names from what runs by
  itself and from the exports of the entry, and blank out the declarations, and the names of imports and exports, that
  nothing reaches. No checker, one walk of each file. `elideDeadTopLevelBindings` (#3418) stays what it is, a pass over
  the variables of a one-source program that also handles scripts and dynamic code; both share `isPureInitializer`.
- `prepared-dead-bindings.ts`: `elideDeadCode` runs both, on one analysis. A file that fails the compile keeps its text,
  so an early error in code that never runs is still reported. TypeScript's warnings about such code are not.
- `source-dynamic-provenance.ts`: a method call on a string is one that the dispatcher answers, whether the string is
  annotated or not. `isTypedString` and the new question share `isString`.
- `dynamic-value-legalization.ts`: in a program without any function value, a call through a value is the run-time abort
  where it runs, not a refusal of the whole function. `typeof x === "number" ? x : x.cents()` trapped for a number when
  the program held no function value, and leaving unused code out makes such programs more common.
- `withBlanks` (`deadcode-elide.ts`) is the one function that blanks out text, `hasDecorators`
  (`shared/class-syntax.ts`) replaces three copies.

Not covered: functions inside functions (their text is part of the outer function's `toString`), classes with a
superclass, and what a CommonJS file puts on its `exports`.

Acceptance: a shortened program behaves in Node as the whole one does, for all packages of the npm corpus and for random
module graphs; unused code is gone from the program; the crash answers what JavaScript does.

## Result

- `cookie` as the npm page measures it (`parseCookie` of eight pairs): 3,650 to 2,370 ns, 117 to 57 KB (minimum of 25
  rounds, twice, against main 52fd9a9e8; Node 530 ns).
- Sample calls of the npm corpus: 6 of 68 programs change, their size by up to 19 % (`leven` 104 to 85 KB). Their speed
  stays within the noise (geometric mean 1.00 of 9 calls), because each program calls most of what it imports.
- The shortened sources answer in Node what the whole ones do: 134 packages (54 shortened) and 4,500 random graphs of 2
  to 4 modules.
- An independent review found these faults, all fixed with a test, except where noted: a module that lost its only
  `export` became a sloppy script; `eval` reaches other files; the guarded call above; a decorated parameter;
  `export { undeclared }`; and quadratic time (20,000 unused functions: 7.6 s, now 0.3 s). Left alone: the factory
  function that JSX names, since no Prepared body lowers JSX.
