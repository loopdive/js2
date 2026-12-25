---
id: 9372
title: "IR: a member access of `__proto__` runs Object.prototype's accessor"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: annex-b-proto
es_edition: multi
goal: spec-completeness
related: [8211, 8462, 7354]
assignee: "ttraenkler/proto-setter"
origin: "ES5 IR lane wave 5 (2026-12-25), family proto-setter: language/types/object/S8.6.2_A8.js"
---

# #9372 — `x.__proto__ = y` and `x.__proto__` on the Prepared path

## Problem

```js
var x = Object.preventExtensions({});
try { x.__proto__ = {}; } catch (e) {}
Object.getPrototypeOf(x) === Object.prototype;
```

aborted on the Prepared path: "member write '__proto__' of an object needs Object.prototype's accessor"
(`language/types/object/S8.6.2_A8.js`, the one ES5 file of the family that fails on main). Every constant-key write
of `__proto__` aborted, and a read aborted unless the receiver owned the key. The realm's Object.prototype holds the
`__proto__` accessor property, but its getter and setter are `unavailable` catalog rows: a [[Get]] or [[Set]] that
reaches them traps (`unreachable` in `%set Object.prototype.__proto__%:algorithm`).

## Implementation Plan

Measured 2026-12-25 on main f57984a02 (`prepared-census.mts --harness real`): of the 41 ES5, ES2015 and untagged
test262 files that spell `__proto__` (`.tmp/family.txt`), 23 pass; 7 of the failures abort on this member access.

- **Module.** New `src/ir/program/dynamic-proto-accessor.ts` (one concern: the root's `__proto__` accessor for a
  member access). It exports `ProtoAccessor`, handed to the member-access builders like `proxies`:
  - `reached(holder, key, accessor, other)`: the first owner of the key on the holder's chain is the root (a walk
    by [[GetPrototypeOf]] with has-own, through `prototypeWalk` of `prototype-chain.ts`; a proxy ends it);
  - `set(target, proto)`: §20.1.3.8.2, which is `withPrototype` + `orThrow` + `ordinarySetPrototype` of
    `dynamic-set-prototype.ts`, the same [[SetPrototypeOf]] as `Object.setPrototypeOf`. `withPrototype` gains an
    `invalid` arm (the setter ignores a non-object value where the static throws). No second implementation.
- **Member access** (`dynamic-member-access.ts`): `constantWrite` runs the setter where `reached`, else the ordinary
  put; a primitive receiver's write does nothing there (the setter ignores a non-object `this`); a proxy receiver
  still refuses. `constantRead` answers [[GetPrototypeOf]] where `reached`, else [[Get]]; this replaces the
  object case of the own-first read, which is left for functions alone (one arm instead of a kind-parameterised one).
- **Analysis** (`source-plain-objects.ts`): a write of `__proto__` sets `ProgramObjects.setsPrototypeOf`, as
  `setPrototypeOf` does, so chain-based shortcuts (tags, `instanceof` of functions) walk the links. (Review fix)
  `ProgramObjects.redefinesRootProto`: the program may give Object.prototype another `__proto__` (a key writer's
  definition by that key or by an unspelled one, through `memberWrites` of `realm-member-writes.ts`, or a deletion by
  it, after which a write makes a data property). There, reaching the root's property is the run-time abort.
- **Quality acceptance.** No duplicate of [[SetPrototypeOf]]; the accessor arms are built lazily, so a program without
  a `__proto__` access keeps its Prepared bytes (`scripts/prepared-byte-identity.mts`, base vs branch).

## Review

Adversarial review (2026-12-25) and the resolution of each finding:

1. **BLOCKER, `reachesRootAccessor` trusted any root property.** After
   `Object.defineProperty(Object.prototype, "__proto__", { value: 7, … })` or a user accessor, the access ran the
   realm's steps (`b2.js`: `1`/`false` for node's `undefined`/`true`; `d2.js`: the user setter never ran). An identity
   test of the descriptor's `get`/`set` against the realm's functions is not possible: the realm does not hold
   `%get/set Object.prototype.__proto__%` as intrinsics (`js.object.intrinsic` traps for them; making them held is a
   realm-catalog change). Fixed by the analysis instead: `ProgramObjects.redefinesRootProto` is set where the source
   defines a member by the key `__proto__` or by a key it does not spell (`Object.defineProperty(o, k, d)`,
   `__defineGetter__`, `Object.assign` of an unknown object, `Reflect`, `with`), or deletes one by `__proto__`
   (`delete Object.prototype.__proto__; Object.prototype.__proto__ = 7` makes a data property). The realm's own code
   (`holdsBuiltins`, e.g. the console library) does not count. In such a program, reaching the root's own property is
   the run-time abort "Object.prototype's `__proto__`, which the program may redefine"; an own property, a chain
   without the root and a deleted root's absent key still answer ordinarily. `deletesRootConversion`'s key reading
   is now the shared `deletedKey`. Pinned: three abort cases and the deleted-root case against node.
2. **SHOULD-FIX, duplicated `orThrow(…CANNOT_CHANGE…ordinarySetPrototype…)`.** Fixed: `setPrototypeOrThrow` in
   `dynamic-set-prototype.ts`, called by `objectSetPrototype` and the setter; `CANNOT_CHANGE` is no export any more.
3. **NIT, the delaying wrapper in `constantWrite`'s `put`.** Kept, with the reason as a comment: building
   [[SetPrototypeOf]]'s arms takes fresh values (`unlessTagSource`'s identity test), so building them for every
   constant write would shift the Prepared output of every other write.
4. **SHOULD-FIX (test), the value of the assignment.** Pinned against node: `(o.__proto__ = p) === p`,
   `o.__proto__ = 5`, `(o.__proto__ = null) === null`, a primitive receiver's, a non-extensible object's.

## Result

- Family (41 files, `.tmp/family.txt`): 23 → 29 pass. New passes: `S8.6.2_A8.js` (ES5),
  `Object/prototype/__proto__/set-cycle.js`, `set-non-extensible.js`, `TypedArrayConstructors/ctors/no-species.js`,
  `object/__proto__-permitted-dup-shorthand.js`, `module-code/namespace/internals/get-str-not-found.js`. No loss.
- Guards (2026-12-25, branch on f57984a02): ES5 guard (`/home/user/lanes/w5/es5-guard.txt`, 1,474 files) 1363 → 1364
  pass, 0 lost; ES2015 guard (`es2015-guard600.txt`) 509 → 509, 0 lost.
- Byte identity: `scripts/prepared-byte-identity.mts`, all 805 proving programs identical, base vs branch.
- After the review fix (branch on f57984a02, `--jobs 1`): family 23 → 29, the same six, 0 lost; ES5 guard 1363 → 1364,
  0 lost; ES2015 guard 509 → 509, 0 lost; byte identity again 805/805 identical.
- `tests/issue-9372-proto-accessor.test.ts`: extensible, non-extensible, cycle, Object.prototype, invalid values,
  primitive receivers, own / inherited / root-less `__proto__` properties, the assignment's value, a deleted root
  property, against node; and the abort where the root's property may be a data property, the program's accessor or
  one a write made after a deletion.
- Remaining: the accessor's function values (`Object.getOwnPropertyDescriptor(Object.prototype, "__proto__").set`,
  8 files: "call through a value of a built-in the realm cannot call"), a proxy receiver or a proxy reaching the
  setter (`set-abrupt.js`, `set-cycle-shadowed.js`), a computed `__proto__` key, and a primitive's read
  (`(1).__proto__`), which still reach the realm's unavailable functions. A program that may redefine the root's
  `__proto__` (`redefinesRootProto`) aborts where an access reaches it: answering it needs the realm to hold the
  accessor's functions as intrinsics, for an identity test.
