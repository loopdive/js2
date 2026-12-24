---
id: 9147
title: "Prepared IR path: toString, valueOf and constructor of a value without a type"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8142, 8600, 8983]
assignee: "ttraenkler/npm-corpus"
---

# `x.toString()` ended a small program

Measured on main (4e248a190, 2026-12-24), each a whole program:

```js
const f = (x) => x.toString();
console.log(f(5)); // aborts: member read 'toString' of a number needs Number.prototype's properties
console.log((255).toString(16)); // the same
const g = (x) => +new x.constructor(3);
console.log(g(new Date(1))); // aborts: a built-in this program cannot call through a value
```

A program holds only the built-ins that its source can reach. `toString`, `valueOf` and `toLocaleString` counted as a
reach of Object.prototype alone, and `constructor` as none, so a primitive receiver found no prototype and a constructor
read from a value could not run. A larger program often held them by accident, because it names `Number` or `String`
elsewhere. date-fns copies dates with `new date.constructor(value)`.

## Implementation Plan

- `src/ir/objects/source-plain-objects.ts` (`programObjects`, which decides what a program holds):
  - a read of a member that all values inherit holds the prototypes of the primitives its receiver may be;
  - a `constructor` that is called, constructed or handed on holds, as callable values, the constructors whose names the
    source spells and whose families it holds. `constructorsReadByName` (#8983) shares that search.
- `src/ir/dynamic/source-member-owners.ts`: `primitiveOwnersOf`, by the receiver's type where the value is sure to have
  it, beside `mayReadRootOf`.
- `src/ir/objects/inherited-member-reads.ts` (new, split out of `source-plain-objects.ts`): the syntax questions, which
  reads of `constructor` and the conversion methods hand on what the realm holds.
- Not counted, so that a primitive there still aborts by name: a read off `this` or `X.prototype`, which is the
  program's own class; a member taken by a pattern (`({ toString }) => …`); and `toLocaleString`, which the realm answers
  without grouping a number's digits.

Cost: about 10 KB before optimization for a program that reads such a member and held no wrapper prototype.

Acceptance: `tests/issue-9147-members-all-values-inherit.test.ts` agrees with Node; no npm sample call is lost.

## Result

As planned. All 134 npm packages measured against main on 2026-12-24: is-plain-object 2 of 2 (1 before), minimatch 2 of
2 (0 before) and fuse.js 1 of 1 (0 before) sample calls right, none lost.
