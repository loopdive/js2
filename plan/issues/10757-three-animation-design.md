---
id: 10757
title: "A three.js app with animation has no fixed fields: design"
status: ready
sprint: current
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [10719, 10187, 9698]
related: [9664, 9943]
---

# #10757: A three.js app with animation has no fixed fields: design

This issue holds the design. Each step below gets an issue of its own when it is built.

## Problem

Since #10719 an app that uses three.js without its animation takes 2.5 times (WasmGC) and 2.2 times (linear memory) as long as V8. With
animation, no class has fixed fields, and the same app takes 31 and 24 times as long (main at 3432da33a8, 2026-12-31). One class of
three.js causes it: `PropertyBinding` finds the field that a track animates by its name.

```js
const matches = _trackRe.exec(trackName);              // ".position" gives "position"
const nodeProperty = targetObject[propertyName];
this.targetObject[this.propertyName] = buffer[offset]; // any field of any object, for the analysis
```

## What is possible

The app with all seven tasks, where the places below are simplified by hand (`by-hand.diff` in the project's files), main at 3e0bc717a6
with step 1 as an experiment, median of three processes, warm, ms, 2026-12-31:

| Task      |   V8 | WasmGC | Linear memory |
| --------- | ---: | -----: | ------------: |
| matrix    | 0.80 |   0.75 |          0.83 |
| vector    | 1.62 |   1.77 |          1.84 |
| scene     | 2.21 |   3.49 |          2.19 |
| geometry  | 0.91 |   4.47 |          3.72 |
| raycast   | 3.52 |  32.91 |         28.69 |
| culling   | 0.66 |   1.50 |          1.41 |
| animation | 0.47 |   3.08 |          2.58 |

Geometric mean: 2.7 and 2.4 times the time of V8. This is a ceiling for the steps 1 to 3, not a promise: the hand-written version removes
code that they have to keep and answer rightly. It is all or nothing for `Vector3` and `Quaternion`: with these two refused and all other
classes fixed, vector takes 40 ms and raycast 81 ms (WasmGC).

## What is in the way

Found by taking one away at a time. Each hides the next.

| Place                                                                       | What the analysis takes it for                                             | Step |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---- |
| `Array.isArray(nodeProperty)`, `console.warn(…, targetObject)`, `isNaN(x)`  | code that may run every setter of the object with any value                | 1    |
| `targetObject[propertyName]`, `[objectName]`, `[objectIndex]`               | any property, also `constructor`, and through it everything                | 2    |
| `switch (typeName) { case "string": this.buffer = new Array(…)`             | a branch that can run, so that the buffers hold objects as well as numbers | 2    |
| `dest[i] = …` and `source[i]`, where `dest` is an array or a `Vector3`      | a store under any name into a `Vector3`                                    | 3    |
| `"map" in targetObject`                                                     | a question that only an ordinary object answers                            | 3    |
| `buffer[offset] = this.targetObject[this.propertyName]` into a typed array  | a conversion of a `Vector3` to a number                                    | 3    |
| `this.targetObject[this.propertyName] = …`, where that is `position`        | a store that makes the read-only `position` an ordinary property           | 3    |
| `targetObject.needsUpdate = true` on a `Vector3`                            | a field that the constructor does not make                                 | 3    |

## Implementation Plan

### Step 1: only what runs a setter counts as running it

`Outside.touch` stands for "code may read and write the properties". Split it: what converts, tests or prints an object can run getters,
and only what the language writes to (`Object.assign`, `sort`, `Reflect.set`, …) runs setters.

- Where: `outside.ts` (`#runAccessors`), `accessedBy` and `RUNS_NO_ACCESSOR` in `conversions.ts`.
- `Array.isArray` runs neither. The elements given to `push`, `unshift`, `indexOf`, `lastIndexOf` and `includes` are not looked into.
- Small, useful for other programs, and independent of the other steps.

### Step 2: the analysis knows short lists of texts

A text type gets the list of the texts it can be, up to a limit (16), above which it is `string` as today. A second kind says "cut out of
one of these". A piece of `".position"` can only be a name that occurs in it. Of all names that objects of the program have, that is
`position` alone.

- `exec`, `slice`, `substring` and `split` give "cut out of". Joining or replacing gives `string`.
- A key of such a type means those names of the receivers that are in the list, or in one of its texts. #10719 has the way that compiles
  this: `choices` in `sealed-facts.ts` and `dynamic/named-keys.ts`. Its last arm is the general access, for a name that no object has.
- `switch` and `===` on a text decide the branches (`conditions.ts`). The track classes that the app makes have the `ValueTypeName` "vector"
  and "quaternion", so the branch for "string" does not run, and all buffers hold numbers.
- One mechanism, not two: `leading-keys.ts` follows "constructor" and `__proto__` with its own types ("all", "around", "piece"). They are
  the special case of this list for two texts. The step moves them onto it, and `passed-names.ts` as well, or it is not worth its code.
- Risk: more types mean more work for the analysis, which gives up after a number of calls. Measure Lodash, Acorn, moment and TypeScript
  before and after. Texts that only go into messages must not carry a list: only those that reach a key or a comparison do.

### Step 3: an instance with fixed fields answers rare questions too

Today one such question anywhere refuses the class. It should cost only the place that asks.

- Elements: #10187 already gives an instance a place for them, but only where the key is proven an index. `i` in `dest[i]` is a number: extend
  it to those whose texts cannot be a field's name.
- `in` with a spelled name, a conversion to a number, and a store that an accessor or a read-only property answers: compile what the class
  tells, else call the general function.
- `needsUpdate`: a field that is missing at first, as `x number?` is today, or one in the holder of the elements.

### Step 4, only after a measurement: names that come from outside

`GLTFLoader` builds a track's name as `targetNames[j] + "." + PATH_PROPERTIES[path]`. The first part comes from a file, so steps 2 and 3 do not
help apps that load their animations. Two ways:

| Way                                                                                         | For                                         | Against                                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------- |
| Know the end of a text, and that `\.([^.]+)$` cuts out only what follows the last dot       | no cost at run time, fits step 2            | works for this kind of pattern only                        |
| Fields that can hold "something else, look beside": one test for each read of such a field  | works for every name, helps other libraries | costs time at every read, and touches all of `sealed-*.ts` |

Recommended: the first, when steps 1 to 3 are on main. The second overlaps with the work on shapes for all objects (IR session B2) and should
be decided there.

### Order and size

| Step | Alone it brings                                    | Size (estimate) |
| ---- | -------------------------------------------------- | --------------- |
| 1    | nothing for this app, fewer refusals elsewhere     | small           |
| 2    | nothing yet, the classes are still refused         | large           |
| 3    | with 1 and 2: up to 2.7 and 2.4 times V8, from 31 and 24 | medium    |
| 4    | the same for apps that load glTF files             | open            |

The whole library with all its exports stays slow after this: its exported functions take names and objects from outside.

### Acceptance

- Correctness: every row of the table above as a small program, compared with Node on both backends, together with the cases that must stay
  ordinary: a cut-out name that is "constructor", a name that no object has, a track that animates a text or an object.
- Speed: the unchanged seven tasks run in at most 4 times V8's time on both backends. Octane and Acorn stay as they are. The analysis does no
  more than 10 % more work on Lodash, Acorn, moment and TypeScript.
- Quality: one kind of type for known texts in the end, no list of names of three.js.

### Division of work

- IR session B2 (Bun AOT) has the shapes of ordinary objects. Steps 1 to 3 do not touch them.
- "Speed up Acorn against V8" has the proofs for classes as bundlers write them, and wrote `leading-keys.ts`: step 2 is agreed with that thread
  before it starts.
