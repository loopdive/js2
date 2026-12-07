---
id: 7807
title: "Read inherited Object methods through the prepared RegExp prototype"
status: done
created: 2026-12-05
updated: 2026-12-07
completed: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7739
depends_on: [7739]
---

# Inherited Object methods on RegExp.prototype

Three original ES5 cases read `RegExp.prototype.hasOwnProperty` before they
examine the descriptors of `global`, `multiline` and `ignoreCase`. Reading the
flag getters directly already succeeds. The indirect read used to stop in
the WasmGC realm's named abort on the partial RegExp prototype.

When a lookup misses stored properties, the realm now recognizes the authentic
RegExp prototype and the three inherited Object.prototype method names. It
then follows the prototype link stored in that realm. An own property or
getter installed by user code wins at the original receiver, and changes on
Object.prototype remain observable.

On the integrated compiler at `257e3d7d842d`, the canonical standalone IR
runner recovered four of the 66 original ES5 files with that named abort.
The twelve preselected passing controls also passed. All four recoveries
executed emitted WasmGC with their original harness. The scoped runtime tests
also check unrelated partial objects, unimplemented RegExp methods, enumeration,
replaced inherited methods, and installation and deletion of an own getter.

## Implementation Plan

- Use the realm catalog in `src/runtime/contracts/native-realm-catalog.ts`
  to describe the exact receiver identities and inherited method names.
- Reuse the existing `findOwn` proof in the WasmGC builtin property bodies
  for both function and object singletons. After checking stored state,
  read the same live parent field used by ordinary object traversal.
- Keep the receiver test on the marked-object branch. The ordinary object
  path must acquire no extra identity checks. Test inherited reads, method
  replacement and own accessor precedence against a fresh Node realm.

## Merge with main's partial-object shapes (2026-12-07)

Main landed a general mechanism for the same proof (#7816, Math's ordinary
properties): a catalog row's `initialStringKeys` makes its held object a
partial shape. The kernel then treats every string key outside the initial
set as an own miss, and follows the object's stored [[Prototype]] link.
This change now rides on that mechanism. %RegExp.prototype% carries its
complete initial string keys (`constructor`, `exec`, `test`, `toString`,
the accessors and Annex B `compile`), which absorbs #7812's inventory. The
parallel pieces were dropped: the `receiver` form of `provenOwnMisses`, the
RegExp clause in `provesObjectMethodOwnMiss` (main's `provesConstructorOwnMiss`
is kept), and the RegExp exemption in `parentLink`. The row stays `fixed`
(#7826): a key proven missing is a read result only, and a define on the
row still aborts.

On the merge with main `ce1be7022`, the standalone IR runner passes the four
target files and 10 of the 11 paired controls. The failing one,
`RegExp/prototype/toString/S15.10.6.4_A9.js`, reads `toString`, which is an
initial key the realm does not implement yet, so it keeps its named abort.

## Tests

- `tests/issue-7739-identity-only-named-abort.test.ts`: "lists every initial string own name of RegExp.prototype, including the legacy compile" (against Node's), "a new key defined on RegExp.prototype ends at the named abort of its row" (fixed row), "inherits Object methods across RegExp.prototype and observes an inherited replacement" (node agreement), plus the named-abort rows for the unmodelled RegExp.prototype names.
