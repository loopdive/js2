---
id: 10174
title: "A program that reads a property under a computed key looks every string method up"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: String.prototype
goal: performance
related: [8624, 9067, 10163]
---

# #10174 — String methods stay the realm's, by the flow

## Problem

`text.charCodeAt(i)` is a direct call only where the program is proven to leave `String.prototype` alone (#8624). That
proof goes by the syntax: one read `list[name]` of an unknown name, or an alias of `Object.prototype`, ends it. Acorn has 21
such reads, so each character that it reads costs a lookup, a comparison with the realm's method, and a boxed number.

The flow over the whole program (#9782) knows more. It has an object for `String.prototype`, follows values through
computed keys and calls, and counts a store into an unknown value for all objects of the language.

## Implementation Plan

- `object-flow/outside.ts`: `leaves(object, name)`, whether nothing can have stored, removed or fixed a property of a
  built-in object. It denies all of an object that code outside the program's files got.
- `object-flow/built-ins.ts`: `keepsMethods(path)` asks that for every method.
- `classes/sealed-program.ts`: `ProgramObjectFacts.keepsStringMethods`, beside the other answers of the same run. The
  analysis runs already, so this costs no compile time worth naming.
- `realm/pristine-prototypes.ts`: `stringMethodsAreKept` joins the two proofs. The syntax still answers for the realm's
  libraries, which the flow leaves out, and for code that is made of a text.

- Two gaps of the flow that the review found, through which a change stayed unseen: `built-ins/runs.ts` did not run a
  built-in that calls itself (`call.call(…)`) again in later rounds, and a key was read off the wrong argument behind a
  spread (`placedArgument` in `passed-names.ts`, which two places now share).

- `tests/issue-8624-direct-string-calls.test.ts` looked for the names of two comparison functions, which conversions need
  too by now, and failed on main. It looks for the lookup itself, as the new test does.

What the flow takes for granted holds here as for the layouts of objects: a key that comes from outside and is spelled
nowhere, or is put together by the program, names neither `constructor` nor a method of `Object`. A path of such keys that starts at a string is noticed.

Acceptance: every program of `CHANGED_METHODS` and 25 more ways to change a method are noticed; the direct call is there
on both backends; one more predicate and no second copy of a proof.

## Result

250 parses of Acorn's own source, seconds, Node 25.9, 2026-12-27, on the branch of #10163, two runs each:

| Target | before | after |
| --- | --- | --- |
| WasmGC | 7.5 | 6.8 / 7.1 |
| linear memory | 8.4 / 8.4 | 7.6 / 7.8 |
| native | 5.8 / 6.1 | 5.3 / 5.3 |

This is Acorn without the last line of the benchmark page, `globalThis.program = …`. With that line, code outside the
file counts as holding every object, and nothing is proven. That is a cause of its own.

Two kinds of programs get nothing yet: those whose exports have no types, as the bridge that converts their values reads
and stores under any key, and those with a library such as timers (#10137 has the proof for these).

`Array.prototype` has the same question (`prototypesArePristine("Array", …)`) and could take the same answer later.
