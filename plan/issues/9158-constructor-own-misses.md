---
id: 9158
title: "Prepared path: a key a built-in constructor lacks, read through a value of it (`v.constructor.isBuffer`), ends the program"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: builtin-function-properties
goal: ir-full-coverage
sprint: current
parent: 7354
related: [8547, 8812]
---

# A key that a built-in constructor does not own, by a value of it

## Problem

```js
const isBuffer = (o) => o.constructor && typeof o.constructor.isBuffer === "function";
isBuffer({ a: 1 }); // Object has no isBuffer: the program ends here
```

Many npm packages test for a Buffer this way (flat, kind-of). A realm holds a constructor in part (`identityOnly`) and
aborts on a key it cannot place. #8812 lets a key pass that the source names on the constructor itself
(`Object.extend`). Here the source names it on some value.

## Implementation Plan

The catalog knows all own keys of most constructors (`completeRow`, #8547), and the realm knows which it stored. So the
kernel asks the opposite question: is this one of the few keys the constructor owns and the realm left out? If not, it
is a miss, for every key, a computed one included.

| Module | Change |
|---|---|
| `src/runtime/contracts/realm-own-misses.ts` | `unstoredOwnKeys(id, stores)`: the keys left out, or `undefined` where the catalog lists not all keys. `constructorOwnMisses` becomes the yes or no question its last reader asks (`mayOwnUnmodelled`) |
| `src/backend/wasmgc/resources/native-builtin-functions.ts` | `ownMissKeys`: the keys left out, or as before the keys known missing (`SharedArrayBuffer`, `Intl`, disposable stacks) |
| `src/runtime/wasmgc/values/builtin-function-property-bodies.ts` | the guard of a constructor compares with the keys left out; the loops over keys share `testEachKey` |
| `src/ir/program/**`, `src/backend/wasmgc/program/**` | the per-use census `ownMisses` of #8812 goes: no list of the program's keys is needed |

Acceptance

- Correctness: `tests/issue-9158-constructor-own-misses.test.ts` equals Node; a key the constructor owns and the realm
  leaves out (`Object["group" + "By"]`) still ends the program by name.
- Quality: less plumbing than before, no new kernel function.

## Result

2026-12-24, on main 1684a0b177.

- flat: 0 to 2 of 2 sample calls; kind-of: 4 to 6 of 7 (the last needs `Function.prototype.constructor`).
- The 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes as main.
- Size: semver 233,976 to 235,117 bytes, deepmerge 440,242 to 440,392, mustache 736,778 to 734,802, lodash.isequal
  2,228,873 to 2,227,053.
- 442 small programs read one of 34 keys (inherited, left out, legacy, missing) off a constructor, by a spelled or a
  computed key: 326 answer as Node 24, 116 end by name, none answers differently.
- `"" + Array` runs now and gives the text every built-in has here, `function () { [native code] }` (#8631), as
  `String(Array)` did before.
- Rows that expected the stop now expect Node's answer (#7692: `Array` and `Object` with an absent key) or moved to a key
  that still stops (#7739: `"" + Array` runs now); the one of #8812 is covered by the new test.

## Review findings (2026-12-24, fresh context, about 210 further programs)

| Finding | Change |
|---|---|
| the new row on `"" + Array` compared the built-in's text | compares what the text does not decide |
| one field `keys` with two opposite meanings | `OwnMissKeys`: `leftOut` or `lacked` |
| the list of keys was checked for 8 constructors | for every one the catalog lists |
| `super[k]` reaches an old gap | issue #9170 |
| `Map.__lookupGetter__` read as a value is `undefined` | old for every object and function, not changed |

## Not part of this

- `{}.constructor` in a program that nowhere reaches `Object.prototype`, and the `constructor` of a function: named
  aborts of their own.
- `super[k]` with a computed `k` that names an inherited built-in member the realm left out (#9170): it answers
  `undefined` below a user's class or `Error` already, and now below the other constructors too, where it ended the
  program.
