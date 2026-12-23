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
  most `Math` functions through their value. PR 8454 (#8402) adds that:
  after merging main (2026-12-23) raytrace runs its set-up, one iteration and its tear-down without a stop.
- The tests of #7350, #7580 and #7739 that expected a stop or a refusal of such a program (`Object.keys = f`,
  `Object["defineProperty"] = f`, `Object.hasOwn(Boolean, "foo")`, …) now expect Node's answer.
- 400 of the 805 proving programs (rows 0 to 399) compile to the same bytes, or the same refusal, as main 2026-12-23.

Still stops (each ends the program or refuses it, none answers wrong):

| Program | Stop |
|---|---|
| a key the program never names on the constructor, known only at run time (`o[k] = 1` with `o` = `Array`) | run time |
| a key written through another name of the constructor (`var O = Object; O.k = 1`) | run time; the kernel would need the list of the keys it does not hold |
| a member the catalog knows and the realm lacks (`Number.parseFloat`, `Array.fromAsync = 1`) | refused by name |
| any own static of `SharedArrayBuffer`, `WeakRef` or `FinalizationRegistry`, whose complete key lists the catalog lacks | refused by name |
| `Array.constructor` or `.valueOf` where the constructor does not own one (never written, deleted again, or inherited: `Error.valueOf = f; TypeError.valueOf()`) | run time, by name: Function.prototype's own member is missing |
| `"" + Array` after `Array.toString = f` (`String(Array)` works): the default conversion asks for `valueOf` first | run time |
| a source function's or class's own `constructor` (`function F() {} F.constructor = f; F.constructor()`) | run time, by name; not part of this issue, unchanged |

A call of a missing member throws Node's TypeError with the text "Value is not callable", as every dynamic call does.

## Review findings (2026-12-23)

| Finding | Change |
|---|---|
| S1 dead conditions and `IDENTITY_ONLY_KEYS` | removed. `constructorOwnMisses` alone gives the same refusal for all 40 realm constructors and every string key of the catalog (enumerated before the removal, no difference) |
| S2 the same fact proven twice | `provesConstructorOwnMiss` left the catalog. `lacksOwnKey` in `realm-own-misses.ts` is the one proof, for the front end and for the backend's list of inherited methods |
| S3 an own `toString` could be written, not read | a read of a named constructor asks for its own property first; only past it does the program stop. The arm is shared with the one for Object.prototype's accessor (`ownFirst`, `readOwnBeforeInherited`) |
| S4 further stops | the table above |
| S5 parenthesized write target | `isWrittenObject` answers for `Object` and for `Math` (`(Math).pow = f`) |

Merged with main 645a718e00 (2026-12-23): main's `Function.prototype.toString` (#8338) answers `Array.toString` and
`String(Array)` where the constructor owns none, so the rows that expected a stop there now ask for `constructor`.
