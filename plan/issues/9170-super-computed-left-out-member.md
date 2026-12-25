---
id: 9170
title: "Prepared path: `super[k]` with a computed key answers `undefined` for a built-in member the realm left out"
status: done
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: low
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: super
goal: ir-full-coverage
sprint: backlog
parent: 7354
related: [7692, 8901, 9158]
---

# `super[k]` with a computed key does not ask what the realm left out

```js
class X extends Error { static g(k) { return typeof super[k]; } }
X.g("bi" + "nd"); // node: "function", standalone: "undefined"
```

`o[k]` asks `js.object.unheld` first and ends the program by name (#7692). `superReference`
(`src/ir/objects/super-references.ts`) calls the shared [[Get]] without that question.

## Implementation Plan

- The shared member accesses (`dynamic-shared-member-access.ts`, #8863) get two members whose receiver is not the object
  looked up, `get_from` and `set_from`. Their body is `computedAccess`, as for `Reflect.get` with a receiver, so there is
  no second copy of the question.
- `superReference` calls them for a computed key. `super.x` and `super["x"]` spell theirs and keep the shared [[Get]] and
  [[Set]]; `literalFieldName` decides which it is.
- Acceptance: the program above ends by name; `super.name` keeps its bytes.

## Result

`tests/issue-9170-super-computed-left-out-member.test.ts`. The program above, and the same below a user's class, end by
name; programs that read, write or call by any other key answer as before.
A program with a computed `super[k]` grows by up to 2.4 %, others keep their bytes (all 805 rows of
`scripts/prepared-byte-identity.mts` equal main 0a98d10124).

Cost: a key found one level above the super object takes 2.5 times as long as before (3 million calls 170 ms to 440 ms,
Node 22, 2026-12-25), since the question walks the chain; a key the super object owns takes the same. To keep that small,
`computedAccess` no longer asks HasProperty first, whose two answers led to the same access; an inherited `o[k]` gains
from it too (about 1,190 ms to 1,050 ms).

A fresh-context review (about 45 programs) found no answer that differs from Node and did not on main. It asked for the
timing above, for one split of the spelled and the computed key (`superKey`), and for a branch by operands instead of by
name. Not taken: `Reflect.get` and `Reflect.set` with a receiver keep writing the access at their site, since they pass
an unconverted key.
