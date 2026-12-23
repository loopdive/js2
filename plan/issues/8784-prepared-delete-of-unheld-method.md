---
id: 8784
title: "Prepared: `delete root.toString` is not seen where the program never names `Object.prototype` (NaN for a TypeError)"
status: done
assignee: ttraenkler/session-j
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
sprint: current
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7671, 8758, 8783]
---

# #8784 — a delete the realm does not notice

## Problem

```js
const root = Object.getPrototypeOf({});
delete root.toString;
Number({}); // TypeError: Cannot convert object to primitive value
```

On the Prepared path (main 60e79b10b5, 2026-12-23) this is NaN, and `"" + {}` is "[object Object]": a wrong answer.

Measured by single programs on bef321fdec, 2026-12-23. Right already: `Reflect.deleteProperty(root, "toString")`, a delete
with a key held by a variable, and a replacement by assignment, `Reflect.set`, `Object.defineProperty` or a pattern.
Wrong: a delete that spells the key, by member or by literal, also after the program had replaced the method. A
concatenated key (`"to" + "String"`) aborted.

**Cause.** `programObjects` (`src/ir/objects/source-plain-objects.ts`) decides from the source whether the realm holds
the Object family, and with it the conversion methods of `Object.prototype`. A spelled delete of one did not count.
`Object.getPrototypeOf({})` is folded, so the program seems never to name `Object`. The realm then holds no `toString`,
the delete finds nothing, and the conversions answer "[object Object]" for the method they believe was left out.

## Implementation Plan

- `source-plain-objects.ts`: a spelled delete of a conversion method of the root (`objectPrototypeConversion`) adds the
  Object family, like the presence test `"valueOf" in o` beside it. The key is what `exactKey(keyValues(…))` answers.
- With the family the realm holds `%Object.prototype.valueOf%`, which the realm's own ToPrimitive of an array's length
  calls. Its body was only the abort; it answers an ordinary object with itself since #8758, where it was moved from here.
- The first proposal of this issue was an abort in the realm's [[Delete]]. It is not needed: with the family held, the
  delete and the conversions after it are right.
- Code quality: no new key reader, no second place that decides what the realm holds.

## Acceptance criteria

- `Number({})` and `"" + {}` after each spelling of the delete agree with node.
- The proving programs keep their bytes; no test262 file with such a delete loses its pass.
- `list.length = { toString: … }` answers as before in a program with such a delete.

## Result

Standalone, IR path, bef321fdec against 2c7421735c, 2026-12-23, one run each. 473 test262 files (the 45 that spell such
a delete and the 428 that set an array's length); the runner took 464 of them:

| | Before | After |
|---|--:|--:|
| pass | 429 | 436 |
| fail | 27 | 20 |
| compile error | 8 | 8 |

No pass is lost. The seven gains delete `Number.prototype.toString` or one like it, and then call the root's:
`Number/S15.7.2.1_A4`, `Number/prototype/S15.7.3.1_A2_T1`, `Number/prototype/S15.7.4_A1`, `Boolean/S15.6.2.1_A4`,
`Boolean/prototype/S15.6.3.1_A1`, `String/prototype/S15.5.4_A1`, `String/prototype/constructor/S15.5.4.1_A1_T2`.

Of the 805 programs of `scripts/prepared-byte-identity.mts` (at d93f469de8), 804 are identical. Row 804 changes: its
realm holds `%Object.prototype.valueOf%`, whose body is new.

**2026-12-23, merged with #8758 and main 97dabd64b6.** Since #8523 a program that names `getPrototypeOf` holds the root's
methods, so the example above is right without this change, and so are the tests that reach the root that way. What
needs the scan now is a delete in a program without that name: `delete Number.prototype.toString; new
Number(1).toString()` aborts without it and answers "[object Number]" with it, as do the seven files. Four tests hold
that.

## Not here

`list.length = {}` still aborts where the delete is on another object or removes only the root's `valueOf`: the length
has a conversion of its own (#8783). After `delete root.toString` it is node's TypeError.
