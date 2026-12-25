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

No new survey and no new lowering: the reads of #9136 run. A key taken by a pattern (`{ [k]: v }`) and a Symbol as the
receiver keep the abort by name.

Cost: 13 to 15 KB before optimization, and 0.2 to 0.4 s of compile time, for a program that reads by such a key and held
no wrapper prototype. A program that only indexes arrays by numbers is byte-identical.

Acceptance: `tests/issue-9149-computed-key-of-primitive.test.ts` agrees with Node; no npm sample call is lost.
