---
id: 8812
title: "Prepared path: a static the program adds to a built-in constructor (`Object.extend = f`) refuses the program"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
language_feature: builtin-function-properties
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7350, 7526, 7580, 8547]
---

# A program's own static on a built-in constructor

## Problem

```js
Object.extend = function (destination, source) { for (var p in source) destination[p] = source[p]; return destination; };
Derived.prototype = Object.extend(new Base(), { m: function () {} });
```

Octane's raytrace starts this way (Prototype.js). On the Prepared path the whole program was refused: "Object.extend is
not reachable on this path yet (#7350 B3bc)". A realm holds a constructor in part (`identityOnly`), and a key outside
that part was unknown, so every access of one refused, although the catalog knows most constructors' complete lists of
keys (#8547).

A second refusal hid behind it: `Object.create = f` ended the program at run time, because a write through a member
access did not count as a use that changes `Object`, and its built-in statics stayed fixed.

## Implementation Plan

One question, asked by the front end and by the realm: which constructors does a lookup of this key pass without finding
it?

| Module | Change |
|---|---|
| `src/runtime/contracts/realm-own-misses.ts` (new) | `constructorOwnMisses(id, key)`: the partly held constructors that are known not to own the key, up the chain (%TypedArray% for `Int8Array.k`), or `undefined` where one may own it |
| `src/ir/program/builtin-prototype-keys.ts` | `identityOnlyKeyRefusal` refuses only where that answer is `undefined`. The member access drops its own, narrower exception for reads |
| `src/ir/program/native-object-access-requirements.ts`, `native-realm-requirements.ts` | the census notes those constructors per use, the realm description collects the keys (`ownMisses`) |
| `src/backend/wasmgc/**` | the keys join the list of misses the kernel already accepts for a constructor (`provenOwnMisses`). No kernel code changes |
| `src/ir/program/dynamic-member-access.ts` | a read off a named constructor has one possible kind, a function: no test of the other kinds, and the census sees the receiver |
| `src/ir/objects/source-plain-objects.ts` | a written or deleted member of `Object` makes its statics ordinary properties. No call folds in such a program already |

- The keys are only those the source names on the constructor, so another program holds nothing more.
- Everything after the miss is the ordinary [[Get]], [[Set]], [[Delete]] and call of a function object: `this`, a later
  or conditional write, the TypeError of a call of a missing member.

Acceptance

- Correctness: the rows of `tests/issue-8812-builtin-expando.test.ts` equal Node. The proof never claims a key Node's own
  constructor has.
- Quality: one place answers "does the constructor lack this key"; no new kernel arm.

## Result

2026-12-23, on main 553d6e0f02.

- raytrace compiles and its startup code runs. The first frame then stops at `Math.sqrt(x)`: a program that writes
  under a computed key (`destination[p] = …`) or replaces `Math.random` folds no call of `Math`, and a realm cannot call
  most `Math` functions through their value. PR 8454 (#8402) adds that.
- Three tests that expected the stop of `Object.keys = f`, `Object.defineProperty = f` and
  `Object.defineProperty(Object, "k", …)`, and seven that expected a refusal, now expect Node's answer.

Still stops, by name:

- a key known only at run time (`Object.extend(Object, { k: 1 })`), and a key written through another name of the
  constructor (`var O = Object; O.k = 1`): the kernel would need the list of the keys it does not hold;
- a member the catalog knows and the realm lacks (`String.fromCodePoint`).

A call of a missing member throws Node's TypeError with the text "Value is not callable", as every dynamic call does.
