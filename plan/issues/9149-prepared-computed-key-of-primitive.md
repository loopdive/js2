---
id: 9149
title: "Prepared IR path: a read by an unspelled key off a primitive"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [9136, 9147]
assignee: "ttraenkler/npm-corpus"
---

# `value[key]` ended the program where `value` is a string or a number

Measured on main (0a98d1012, 2026-12-24), a whole program:

```js
const read = (o, k) => o[k];
console.log(read(12, "user") === undefined); // aborts: member read with a computed key of a number
```

lodash reads `value[Symbol.isConcatSpreadable]` of every item it flattens, so `_.sortBy(list, ["user"])` ended there.
#9136 answers such a read where the program holds the primitive's prototype. It held that prototype only where the source
spells `Number`, `String` or one of their members.

## Implementation Plan

- `src/ir/objects/inherited-member-reads.ts`: `wrappersReadFrom` answers for an access without a spelled name too: it may
  read any member. It asks `ownersOf` with the access, where it passed a name whose parent was cast back to the access.
- `src/ir/dynamic/source-member-owners.ts`: `primitiveOwnersOf` answers none where the checker types the key as a number,
  so a loop over an array holds nothing more.
- `src/ir/objects/source-plain-objects.ts`: `programObjects` asks for every member read, not only for spelled ones.

- `src/runtime/wasmgc/values/source-object-bodies.ts`: the walk for members the realm left out (`js.object.unheld`), which
  every read of a missing key takes, compared each held prototype by SameValue; now by identity.

No new survey and no new lowering: the reads of #9136 run. These keep the abort by name: a key taken by a pattern
(`{ [k]: v }`), a Symbol or a BigInt as the receiver, `this[k]` and `o.prototype[k]` off a primitive, and a key that the
checker types as a number and that is none (`(a, k = 0) => a[k]` called with a text).

**Changed answer:** the realm prints `toLocaleString` of a number without grouping its digits. #9147 keeps the abort for it
where nothing else holds Number.prototype; an unspelled read in the program holds it, so `(1234567).toLocaleString()`
then answers `1234567`, where Node answers `1,234,567`. The grouping is a separate issue.

**Cost** (before optimization): 6 to 8 KB for a program that reads by such a key and held no wrapper prototype, 13 to 17 KB
for one without any held prototype, and 0.2 to 0.4 s of compile time. A program whose keys the checker types as numbers
is byte-identical; an index parameter of a JavaScript function has no type and counts as unspelled, and so does a
well-known symbol. Reading a missing key 2 million times: 850 to 876 ms before, 801 to 1023 ms after (three rounds).

Acceptance: `tests/issue-9149-computed-key-of-primitive.test.ts` agrees with Node; lodash has 5 of 5 sample calls right (4 before).
