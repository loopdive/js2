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
  `setPrototypeOf` does, so chain-based shortcuts (tags, `instanceof` of functions) walk the links.
- **Quality acceptance.** No duplicate of [[SetPrototypeOf]]; the accessor arms are built lazily, so a program without
  a `__proto__` access keeps its Prepared bytes (`scripts/prepared-byte-identity.mts`, base vs branch).

## Result

- Family (41 files, `.tmp/family.txt`): 23 → 29 pass. New passes: `S8.6.2_A8.js` (ES5),
  `Object/prototype/__proto__/set-cycle.js`, `set-non-extensible.js`, `TypedArrayConstructors/ctors/no-species.js`,
  `object/__proto__-permitted-dup-shorthand.js`, `module-code/namespace/internals/get-str-not-found.js`. No loss.
- Guards (2026-12-25, branch on f57984a02): ES5 guard (`/home/user/lanes/w5/es5-guard.txt`, 1,474 files) 1363 → 1364
  pass, 0 lost; ES2015 guard (`es2015-guard600.txt`) 509 → 509, 0 lost.
- Byte identity: `scripts/prepared-byte-identity.mts`, all 805 proving programs identical, base vs branch.
- `tests/issue-9372-proto-accessor.test.ts`: extensible, non-extensible, cycle, Object.prototype, invalid values,
  primitive receivers, own / inherited / root-less `__proto__` properties, against node.
- Remaining: the accessor's function values (`Object.getOwnPropertyDescriptor(Object.prototype, "__proto__").set`,
  8 files: "call through a value of a built-in the realm cannot call"), a proxy receiver or a proxy reaching the
  setter (`set-abrupt.js`, `set-cycle-shadowed.js`), a computed `__proto__` key, and a primitive's read
  (`(1).__proto__`), which still reach the realm's unavailable functions.
