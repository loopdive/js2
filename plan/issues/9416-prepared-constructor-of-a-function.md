---
id: 9416
title: "Prepared path: `v.constructor` of a function in a program that does not name `Function`"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: function-constructor
goal: npm-library-support
sprint: current
parent: 7354
related: [7557, 8600, 9147, 9158, 9167]
---

# `v.constructor` of a value that may be a function

```js
const ctorName = (v) => (typeof v.constructor === "function" ? v.constructor.name : null);
ctorName(() => 1); // node: "Function", standalone: ends the program by name
```

"member read 'constructor' of a function needs Function.prototype's properties". kind-of asks every value this way. The
realm's `Function.prototype` has `constructor` where the program holds the Function family (#7557), and only a program
that spells `Function` or a coroutine did.

## Implementation Plan

`programObjects` already holds Object's root for a read of `constructor` that may reach it (#8600), and the wrappers'
prototypes (#9167). The same read now holds the Function family: `readsRootMember` in
`src/ir/objects/inherited-member-reads.ts` becomes `rootFamiliesRead`, which answers the families to hold. Its rules for
a read off `this`, off `X.prototype` and off a type with its own `constructor` stay in one place. `const { constructor } = f` asks the same table (`rootFamiliesTaken`, before `takesConversion`).

Acceptance: Node's answers for every kind of function, for own, deleted and replaced ones; no growth for a program that
does not read `constructor`; one place says which prototypes a member comes from, with no second rule for a pattern.

## Result

2026-12-25, on main ab45184573. kind-of answers all 7 calls (6 before).

- All 805 rows of `scripts/prepared-byte-identity.mts` equal main. A program that reads `constructor` and does not name
  `Function` grows by 0.5 to 1 kB, one with 30 `instanceof` of unknown values by 2 kB.
- A fresh-context review compared about 145 programs with main and Node and found no regression. It found the object
  pattern.
- Left: `this.constructor` in a static method and `X.prototype.constructor` where `X.prototype` is a function still stop
  by name in a program with no other read of `constructor`, since `this` and `X.prototype` are taken for objects.
