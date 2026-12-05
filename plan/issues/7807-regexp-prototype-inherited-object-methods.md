---
id: 7807
title: "Read inherited Object methods through the prepared RegExp prototype"
status: done
created: 2026-12-05
updated: 2026-12-05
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
