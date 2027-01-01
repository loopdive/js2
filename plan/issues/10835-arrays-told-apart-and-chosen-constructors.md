---
id: 10835
title: "Array.isArray narrows a variable, new (a ? A : B)() makes structs, and absent properties need no search"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
depends_on: [10800, 10850]
related: [10134, 10719, 10757]
layer-budget-allow-middle:
  count: 89
  reason: "2027-01-01: one more condition, chosen constructors and absent reads are new; three.js raycasts take a third of the time"
---

# #10835 — `Array.isArray` narrows a variable, `new (a ? A : B)()` makes structs, absent properties need no search

## Problem

After #10800 the raycast of a three.js app took 18.7 ms (WasmGC) against 3.5 ms in V8. The profile (2027-01-01, app
without animation, on `claude/typed-memory-questions`) names two places, together 11 ms:

1. **`index.getX(i)` went through the general method call** (5.5 ms). `BufferGeometry.setIndex` is

   ```js
   if (Array.isArray(index)) this.index = new (arrayNeedsUint32(index) ? Uint32BufferAttribute : Uint16BufferAttribute)(index, 1);
   else this.index = index;
   ```

   The object flow did not look at `Array.isArray`, so the plain array of the caller reached `this.index` too. And a
   `new` that can run two classes refused both their structs.
2. **`geometry.morphAttributes.position` searched the object and its prototypes for each vertex** (6 ms), in a program
   that never stores such a property. The flow already said that every read gives undefined.

## Implementation Plan

- `object-flow/tested-values.ts` (#10134) learns one more condition beside `x === null`, `typeof` and `x`: a call of
  `Array.isArray` with the variable. Where it holds, no primitive is left; where not, no array. It asks each time what the
  callee can be, so a program that replaces the function loses the finding in a later round.
- Where conditions leave nothing of what a variable holds, the read is the undefined that the analysis does not know of,
  in place of all that the variable holds. Otherwise `this.index = index` keeps the array alive in code that never gets one.
- New `classes/constructed-instances.ts`: what a `new` makes, taken out of `factsWith` in `sealed-facts.ts`, which is over
  its size. It asks by callee, and `a ? A : B` has two. The facts key constructions by the callee in place of the `new`.
  A chosen constructor has to be a class that is there for good (`steadyObject`): the code reads it after the arguments.
- New `functions/construct-lowering.ts` takes `new` on a value out of `function-object-lowering.ts` (1,295 lines). `constructSealed`
  is split into its steps; `constructChosen` evaluates the callee and the arguments once and then compares the callee with the class
  that the facts know. Only that one is read again, because that runs no code. A class that is no struct takes the general way there.
- New `classes/absent-reads.ts`: `absentKey`, for plain objects without accessors whose read gives only undefined, and never for a
  private name, which throws. `AbsentMember` in `absent-members.ts` still throws for null and undefined.

Acceptance: same answers as the JS engine on programs with each form and with what takes the proofs away; the Octane and
Acorn programs keep their speed; `sealed-facts.ts` gets shorter.

## Result (2027-01-01, Node 25, least ms of a run)

| Task | WasmGC before | after | linear before | after | V8 |
| --- | --- | --- | --- | --- | --- |
| raycast | 18.7 | 6.0 | 17.7 | 6.0 | 3.4 |
| geometry | 2.2 | 1.0 | 2.1 | 0.88 | 0.76 |

"Before" is #10800. The other four tasks of the app did not get slower, and the modules are 1 % larger.
Acorn parses 1 to 2 % faster; the Octane programs compile to the same bytes.

The gain from absent properties holds only while the program stores none of that name in any such object. An app with morph
targets still searches by name.

## Found on the way

`o[Symbol.match]` gave what `o[Symbol.iterator]` holds: #10850, a bug of main with its own PR, which this branch contains.
