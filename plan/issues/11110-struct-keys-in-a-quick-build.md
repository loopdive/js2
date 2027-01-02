---
id: 11110
title: "A quick build is valid where an instance of a class is a key of a Map, Set or WeakMap"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: bugfix
area: runtime
goal: npm-library-support
sprint: current
related: [10890, 11108]
assignee: "ttraenkler/claude-own-tests"
---

# A quick build is valid where an instance of a class is a key of a Map, Set or WeakMap

## Problem

```js
class P {}
const key = new P(), map = new WeakMap();
map.set(key, 1);
console.log(map.get(key));
```

With `prefer: "quick-build"` the compiler refuses its own output (main b01ae6b86, 2027-01-02):

> Compiling function "__realm_key_hash" failed: struct.set[1] expected type externref, found ref.i31

The packages' own unit tests compile with that option, so one of the Claude SDK's files found it.

## Cause

Since #10890 an instance that is a key keeps its number in a field of its struct. An ordinary object has such a field,
too, of type `eqref`. The field of a struct is a field of a class in the IR, so its type is that of any value,
`externref`. `__realm_key_hash` wrote a reference into both. The other builds rewrite `externref` to `anyref` in the
finished module (`internalGcCarriers`), after which that is valid. A quick build skips that step.

## Implementation Plan

- `src/ir/core/sealed-header.ts`: the field gets the type `eqref`, which the same field of an ordinary object has.
  `newStruct` in `src/ir/classes/sealed-values.ts` starts it with a null of that type.
- General rule: an identity has one type, whichever object holds it. So `__realm_key_hash` stays one code for both.
- Quality: no conversion and no second form in the hash function.

## Acceptance criteria

- [x] Keys of all seven kinds answer as in the JS engine in a quick build: `tests/issue-10890-struct-keys.test.ts`, which
      fails for the quick build without the change.
- [x] The other builds answer as before, and a lookup still does not walk past the other keys (same file).

## Result

Done as planned. The first version converted the number on its way into and out of the field; the review found that a type for
the field makes this needless.
