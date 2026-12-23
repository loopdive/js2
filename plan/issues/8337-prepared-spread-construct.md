---
id: 8337
title: "Prepared IR path: spread arguments in `super(...args)` and `new F(...xs)`"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-ir-8337-spread-construct
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: max
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8316, 8329, 8383]
related: [7979, 8167, 8316, 8329, 8340, 8383, 8470, 8471]
---

# #8337 — spread arguments in `super(...args)` and `new F(...xs)`

## Problem

On the Prepared whole-program path both forms are refused. Probes on the merge of #8316, #8329 and #8383 with main
659909e316, 2026-12-22:

| Form              | Refusal                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `super(...args)`  | `class B has a spread argument in super(…) (#8167), which the Prepared path does not define yet` |
| `new F(...xs)`    | `ir/from-ast: dynamic construct spread argument escaped selection`                             |

Who needs it:

- `harness/temporalHelpers.js` holds both forms (`super(...constructArgs)`, `new construct(...constructArgs)`), so
  every file that includes it stops there once classes in blocks and rest parameters compile.
- 144 files under `test262/test` spell one of the forms themselves (syntax census with the TypeScript parser,
  2026-12-22): ES2015 29, ES2022 3, ES2026 78 and ES2027 3 (nearly all `new Temporal.X(...args)`), staging 31.

## Implementation Plan

### Mechanism

Both forms are ArgumentListEvaluation (§13.3.8.1), which #8316 has for a call through a value, followed by a
[[Construct]] over a list, which #7979 has for `Reflect.construct` and #8167 for `super(…)`.

- **Arguments.** #8316's loop (append a plain argument, exhaust a spread's iterator before the next argument) moves
  out of the call's lowering into one module, and the three callers use it.
- **`super(...args)`** passes the list to the parent's construction, which takes one already
  (`__ir_super_construct(parent, receiver, list)`). Nothing changes behind the front end.
- **`new F(...xs)`** is `Reflect.construct(F, [...xs])`: evaluate F, then the arguments, then IsConstructor(F)'s
  TypeError, then [[Construct]]. The collected array is private to the site, so reading it back is not observable. A
  helper call carries it to the legalization, which runs `Reflect.construct`'s algorithm: source constructors,
  classes, bound functions, proxies and TypedArray constructors come with it.
- **Not in this change.** `Reflect.construct` of any other realm built-in is a run-time abort, so `new Array(...xs)`,
  `new Map(...xs)` and the like stay one. `dyn.construct` keeps the calls without a spread.

### Where the code goes

| Module                                       | Change                                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/ir/functions/spread-arguments.ts` (new) | `spreadArguments` (the array and count of an argument list) and `spreadArgumentList` (its dispatcher list)   |
| `src/ir/functions/function-object-lowering.ts` | `nativeClosureCall` uses the module; `lowerDynamicConstruct` emits the helper call for a spread            |
| `src/ir/classes/derived-constructors.ts`     | `derivedSuperCall` picks the list by whether an argument is a spread                                       |
| `src/ir/classes/prepared-class-refusals.ts`  | the spread refusal of `super(…)` is removed                                                                |
| `src/ir/objects/source-plain-objects.ts`     | a spread in `new` demands what one in a call does (the array family, the iterator key, the list reader)     |
| `src/ir/program/dynamic-reflect.ts`          | `constructOverArrayLike`, extracted from `Reflect.construct`, and the helper's algorithm over it           |
| `src/ir/program/dynamic-realm-calls.ts`, `dynamic-value-legalization.ts` | the helper's symbol and its row                                                |

### Acceptance

Correctness (each against Node):

- argument order and count with several spreads and plain arguments between them, an empty spread, a custom iterator;
- a throwing step or a later argument's throw; a non-constructor's TypeError comes after the arguments ran;
- `new` of a function, a class, a derived class, a bound function and a proxy; an object result replaces `this`;
- `constructor(...args) { super(...args); }` over two levels, and `super(...)` with an iterator that is overridden.

Quality: one argument-collection loop and one construct-over-a-list algorithm in the tree; no new runtime body; no
branch per callee kind in the front end.

Yield: the harness shape files stop later than `temporalHelpers.js`'s classes, with their next refusals listed.

## Result (2026-12-22, standalone, `TEST262_COMPILER_PATH=ir`)

**Harness shape.** The 63 files that stopped at the class in `harness/temporalHelpers.js` (54 Temporal, 9
Array.fromAsync; run `hs1`) all get past it. None passes yet. Next refusal: 62 at `identifier "Temporal" is not in
scope` (the realm has no `Temporal`), 1 at an async closure without a return type annotation.

**Behind that**, each of the 49 members and statements of `temporalHelpers.js` compiled alone behind a stand-in
`Temporal`: 38 compile, 9 stop at a BigInt literal, 1 at `??` with a dynamic left side (`assertPlainYearMonth`), 1 at a
`box of a non-primitive value` (`checkPluralUnitsAccepted`). `checkSubclassingIgnored`, the entry the 1,477 files call,
compiles, but three of the checks it calls hold a BigInt literal.

**Files that spell the forms.** Of the 144, 48 are neither Temporal nor `staging` and have a row (run `sp1`; 3 more in
`intl402` have none). 36 pass, and none of the 48 passes on the base, the merge f02798f881 this change was written on
(run `spb`, same day: 34 compile_error, 14 fail). The other 12:

| Files | Next refusal                                                                            |
| ----- | --------------------------------------------------------------------------------------- |
| 9     | an `arguments` use in a class constructor (#8229, PR 8314)                              |
| 2     | a closure that captures a binding of the script (`resizeWhenConstructorCalled`)          |
| 1     | a class that extends `Uint16Array` (#8340)                                              |

**The algorithm that was extracted.** The 45 rows of `Reflect/construct`, `Proxy/construct` and `call/spread-*` in the
same runs keep their verdicts: 30 pass, 14 fail, 1 compile_error on both sides (11 of the 14 need a second realm).

**After the merges** of #8329, #8441, #8470 and main 4d55a254a3 (2026-12-23) both samples keep their 66 passes, none lost.
One file moves: `Proxy/construct/trap-is-missing-target-is-proxy.js` compiles since #8441 made `class extends Array`, and
stops at the first limit below, a proxy without a `construct` trap (named "new.target in a forwarded proxy constructor",
because the program holds a class). No spread is involved.

## Known limits

Two wrong answers, both older than this change, were found in its review and are fixed on their own: a parent made with
`bind` was called, not constructed (#8470), and all `super(…)` calls of one constructor shared one new object (#8471).

Refused or a named run-time abort, unchanged:

- `new P(...xs)` over a proxy without a `construct` trap (its target's own [[Construct]] is not reached; with the trap
  it works), and `new` over a list of a realm built-in other than a TypedArray's.
- Spread of a string known only as a dynamic value, `super` in an arrow function, `new.target` in a program with a
  derived class, `arguments` in a class constructor (#8229), a proxy as parent, `Reflect.construct` with another
  `newTarget`, and a parent changed with `Object.setPrototypeOf`.

## The import cycle

Since #8316 `function-object-lowering.ts` reaches `dynamic-member-keys.ts` through the iteration helpers (here through
`spread-arguments.ts`), and the latter imported `isFunctionObjectValue` from it. The four names that only ask about the
lane (`isFunctionObjectValue`, `LaneResolver`, `createsFunctionObjects`, `onPreparedDynamicLane`) move to the leaf module
`src/ir/functions/prepared-lane.ts`.

Open: `function-object-lowering.ts` still re-exports them, because open branches of other lanes import them from there.
Remove the re-export when those have landed.
