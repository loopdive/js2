---
id: 10760
title: "A built-in that only reads an object counts as running its setters"
status: done
sprint: current
created: 2026-12-31
updated: 2027-01-01
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9674]
related: [9702, 9878, 10719, 10757]
layer-budget-allow-middle:
  count: 15
  reason: "2027-01-01: getters and setters of an object run apart, and since #10750 also under the names that the language knows alone; the rest is taken out of conversions.ts and outside.ts"
---

# #10760: A built-in that only reads an object counts as running its setters

Step 1 of #10757 (three.js apps with animation).

## Problem

```js
class Quaternion {
  set x(value) { this._x = value; }
}
Array.isArray(quaternion); // for the analysis: x = anything
```

`Outside.touch` stands for "code may read and write the properties", and ran the getters and, with any value, the setters. It is asked for all
that a built-in function gets, whatever that does: `Array.isArray`, `isNaN`, `String`, `JSON.stringify`, `Object.freeze`. Then `_x` is no
number any more, and no proof that rests on it holds. The same went for an object with a `toString` of its own, and for what an iterator
gives.

## Implementation Plan

- `outside.ts`: `touch` takes what can be read, whose getters run, and what can be assigned to, whose setters run with any value. An object that
  becomes text, or has a conversion method, is only read. Its setters run after all where a getter gives a function of the language, which can
  assign to the object: `get toString() { return Array.prototype.push; }`.
- `conversions.ts`: `accessedBy` becomes `readBy`, and `writtenBy` next to it names what a built-in function can assign to. It is the same, less
  what is known: `ASSIGNS_NOTHING` lists functions that assign to nothing, a method of arrays assigns to its array alone, and `Object.assign` to its
  first argument. A function that nobody thought of still counts as one that writes.
- `Array.isArray` reads nothing either.
- #10750 came to main meanwhile: where the language only calls a method, accessors run under the names that it knows (`callByLanguage`).

Tried first and dropped: no setter runs unless code outside the file has the object, and each row of a built-in tells what it stores. That is
exact, but a row that forgets something gives wrong answers. The review found three: `"a".match(o)` sets the `lastIndex` of an `o` that inherits
from `RegExp.prototype`, `copyWithin` gives a setter the `undefined` of an element without a getter, and `push` sets the `length` of a `Set`. All
three are tests now. A second review found the getter above and what `Symbol.species` gives to `split`, which are tests too.

### Acceptance

- What a setter gets stays known beside each of the built-ins that only read.
- Same answers as Node on both targets for each built-in that stores, and no wrong claim of the analysis (`checkClaims`).
- No other answers of the npm corpus, and Octane and Acorn as fast as before.
- Quality: one method runs the accessors of an object, for getters and setters.

## Result

2026-12-31, against main at 383d9596e5:

- The app with animation, simplified by hand as in #10757 (`sevend`): `Quaternion._x` to `_w` and `Euler._y` are numbers in the proven layouts. Before,
  they could be anything. The unchanged app needs steps 2 and 3 as well and gets no faster by this step alone.
- Tests: 33 new ones on both targets. The nine for functions that only read fail without the change.
- 117 test files that use the object flow: 39 of 2,828 tests are red, in seven files. For four files the reds were compared with main and are the same;
  the other three were red there already in the runs for #10719.
- npm corpus: 129 of 134 packages answer everything as Node does. The other five give the same answers as on main.
- Speed guard: Octane and Acorn compile to identical code.

## Found beside it

`Object[["ass", "ign"].join("")](o, {})` traps (`unreachable`) where the program should answer or be refused; `["is"]` in its place works. The
same on main at 383d9596e5.

`Reflect.set(target, key, value, receiver)` runs the setter of `target` with the target as `this` in the analysis, where the language takes the
receiver. The claim for the receiver's field is wrong then, on main too; the answers of the programs tried were right.

A `Map` subclass with `get set() { return Array.prototype.push; }` and a class as `Symbol.species` have wrong claims on main too.
