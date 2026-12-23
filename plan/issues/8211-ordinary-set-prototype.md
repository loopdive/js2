---
id: 8211
title: "Support ordinary and proxy prototype changes in Prepared IR"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7979, 8158, 8167]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# Change ordinary prototype links through Object and Reflect

The existing realm link writer supports ordinary objects and null. Validate
the link before mutation, check identity before extensibility, preserve the
immutable root and reject cycles. Use the same Boolean result for both APIs.
Object throws on refusal and Reflect returns false.

Run proxy handlers after argument validation. Check the actual prototype
after a successful trap on a non-extensible target. Leave unrepresentable
links and nested proxy invariant checks explicitly unsupported.

The native realm catalog grows by one registration. The algorithm lives
in the Prepared program builder.

## Validation

Compare live inheritance, arrays, locked objects, cycles, proxy forwarding,
trap side effects and invalid arguments against Node. Replay the 71 ES2015
failures mentioning setPrototypeOf plus the remaining references across
editions on the standalone IR path.

## Merge with main (2026-12-23)

Merged main 00ae084be9. `checkLockedPrototype` holds the invariant that the
two prototype traps share. On that merge the 104 recorded files that name
`setPrototypeOf` go from 10 to 46 passes on the standalone IR path, none lost.

A fresh-context review of the merge (174 programs against Node) found three
places that assumed a prototype never changes and answered silently wrong.
They stop by name now:

- `replace` and `split` of a RegExp with another prototype (`unlessSubclassMade`).
- The text of an object that may have lost its root (`ProgramObjects.setsPrototypeOf`).
- A TypedArray linked as a prototype (`prototype-unmodelled` in `realm-typed-array-access.ts`).

The review's other findings are fixed too: a proxy passes the check of the new
prototype, `orThrow` serves both the proxy's and the ordinary change, and the
comments that said no prototype can change are corrected.

The merge queue then found one ES5 file lost (`Array/S15.4_A1.1_T9.js`): a program
that reads any computed key while `Object` escapes could reach `setPrototypeOf`, so
every object text without a `toString` of its own stopped. The object's links now
decide at run time (`rootTagBuilder`): a chain that ends at Object.prototype has the
root's text, any other still stops by name. `objectRoot` reads the root as a new
object's link, because naming the intrinsic gives the realm methods the program has
no answers for.

A fresh-context review of that step (about 220 programs against Node) found tags
that ignored the changed chain where a tagged prototype sits behind another, or
behind a primitive's. The change of such a built-in object's own link stops by name
now (`unlessTagSource`), except where the program can name `Symbol` and reads each
tag through the links. Heirs of `JSON` have its tag, which was wrong on main too.
