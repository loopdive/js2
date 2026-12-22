---
id: 8414
title: "Prepared IR path: own-property lookup of a declared function or a built-in global on the global object"
status: done
completed: 2026-12-22
assignee: ttraenkler/sendev-async-closures
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: global-object
goal: ir-full-coverage
sprint: current
related: [8045, 8143, 8250, 8213, 8300, 8352]
---

# #8414 — own-property lookup on the global object

## Problem

`Object.prototype.hasOwnProperty.call(globalThis, "$DONE")`, the first line of `asyncTest` in test262's
`harness/asyncHelpers.js`, stops at the run-time abort `builtins:unmodelled:%GlobalObject%`. `$DONE` is a function
declaration of the Script, so the answer is `true`.

392 test262 files include that helper. On main `23f541439f` (2026-12-22, `TEST262_COMPILER_PATH=ir`, standalone, all
392 files run) 57 of them stop at this abort first; the others are refused earlier for other reasons.

## Measurements

Every cell below is one program, compiled on the Prepared path and compared with node (main `999d893268`,
2026-12-22). The Script declares `var v1 = 1; var v2; let l1; const c1; class K1; function fd; { function bf }; im = 3`.
"abort" is the `%GlobalObject%` abort above.

| Lookup on `globalThis`                              | declared `var`, block function, `let`, `const`, `class`, unknown name | function declaration | built-in global the realm does not store |
| --------------------------------------------------- | --------------------------------------------------------------------- | -------------------- | ---------------------------------------- |
| `hasOwnProperty` (`.call` or as a method)           | right                                                                 | abort                | abort                                    |
| `propertyIsEnumerable`                              | right                                                                 | abort                | abort                                    |
| `Object.hasOwn`, computed key                       | right                                                                 | abort                | abort                                    |
| `Object.hasOwn`, `in`, descriptor, **constant** key | abort                                                                 | abort                | abort                                    |
| `in`, computed key                                  | right if present; a miss aborts                                       | right                | right                                    |
| `Object.getOwnPropertyDescriptor`, computed key     | right                                                                 | abort                | abort                                    |

Three causes:

1. **The realm knows the answer, but only `in` asks.** #8045 gives the kernel the global object's own keys that its
   storage lacks (`globalEnumeration`: `declared` and `hidden`). `buildBuiltinFunctionHas` answers from them;
   `js.object.has-own` goes straight to the own-property find, which aborts on each of them.
2. **`globalThis` next to a constant key is not seen.** `scriptVarProperties` observes the key of `"x" in this` and
   `Object.hasOwn(this, "x")`, but asks `isGlobalObject`, which means `this` only. `globalObjectEscapesAt` rightly says
   that the same use of `globalThis` is no escape, so nobody records the key.
3. **A computed `in` miss is never proven.** `buildComputedPropertyKnown` (#8250) treats every held object on the chain
   as incomplete, the enumerated global object included, although its miss is already proven when the walk passes it.

## Implementation Plan

Target structure, one change per cause, each in the module that already owns the question:

1. `src/runtime/wasmgc/values/builtin-function-property-bodies.ts`: `unstoredGlobalKey`, next to `enumeratedGlobal`,
   is the one test "the object is the enumerated global object and the key is one it has without storing it", with one
   arm for a declared key (enumerable) and one for a hidden key (not enumerable). `buildBuiltinFunctionHas` uses it in
   place of its own copy, and `buildSourceObjectHasOwnDefinition` puts it before the find. A key in these lists cannot
   have been deleted or redefined: a delete, define or write of an unstored key still aborts.
2. `src/ir/realm/script-var-properties.ts`: one local predicate for "this expression is the global object" (`this` or
   the pristine `globalThis`), asked at every place that now asks `isGlobalObject` alone. A constant key whose presence
   is tested (`in`, `Object.hasOwn`) and which no storage holds sets the existing `readsUnstoredKeys`, so the realm
   describes the object's keys for it. A plain read or a descriptor of such a key does not: it would still abort on the
   value, only with a larger program.
3. `buildComputedPropertyKnown`: the enumerated global object is not one of the incomplete objects.

Reuse and leftovers of the neighbouring PRs (read 2026-12-22, all open):

- PR 8298 (#8213) stores `eval`, `parseInt`, `parseFloat`, `isNaN` and `isFinite` on the global object. A stored key is
  not in `hidden`, so nothing here answers for it and the two changes compose.
- PR 8376 (#8300) decides which declaration a Script function name means. It does not touch lookups on the object.
- PR 8405 (#8352) changes which identifiers resolve to a Script `var`. It edits other lines of the same function.
- Left over by all three, and by this issue: the **value** of an unstored key. `Object.getOwnPropertyDescriptor(this,
  "fd")` and `this.fd` need the function object (CreateGlobalFunctionBinding), and those of `Array` or `Math` need the
  realm's object. They keep the named abort.
- Also left: a Script without any declaration (the plan carries the key list only where it is not empty), an object
  that inherits from the global object, and an ES module.

Not taken from the unfinished diff of the previous agent: it merged `js.object.has-own` into the kernel's own `hasOwn`
role. Every program emits that role, so every program's bytes would change.

Correctness criteria:

- Each cell of the table agrees with node, except the values named as left over, which abort.
- A program without such a lookup is byte-identical (`scripts/prepared-byte-identity.mts`, base against head).
- No pass is lost in the files that include `asyncHelpers.js`.

Quality criteria: no second list of the global object's keys and no second test over them; no new module; no branch
for a name or a file.

## Result

All runs 2026-12-22, `TEST262_COMPILER_PATH=ir`, target standalone, honest oracle, `POOL=1`. Base is main
`999d893268`, head is the same tree with this change.

| Files                                                                                | Base pass | Head pass | Lost |
| ------------------------------------------------------------------------------------ | --------- | --------- | ---- |
| the 57 of the 392 `asyncHelpers.js` files that stopped first at this lookup          | 0         | 3         | 0    |
| 59 neighbours: `globalThis`, `this` and undeclared-key tests                         | 21        | 23        | 0    |
| 44 further files that enumerate the global object or ask it for an own property      | 13        | 17        | 0    |

None of the 57 stops at the lookup any more. Of the 54 that still fail, 52 stop next at `Promise.allKeyed`,
`Promise.allSettledKeyed` or `Promise.try`, which this path does not reach yet, and 2 at a BigInt literal. The other
335 files with the helper are refused before the lookup; they were not run on the head.

- The six new passes outside the helper files are the `propertyIsEnumerable` tests of `parseInt`, `parseFloat`,
  `encodeURI`, `encodeURIComponent`, `decodeURI` and `decodeURIComponent`.
- `scripts/prepared-byte-identity.mts`, 805 programs, base against head: no difference.
- `tests/issue-8414-prepared-global-object-own-property-lookup.test.ts`: every kind of name in every form of the lookup, and the named
  aborts of what is left over.

Still a named abort or refusal, as on the base: the descriptor and the value of an unstored key, a write, define or
delete of one, a Script with no declaration, `"__proto__" in globalThis`, a constant `"length" in globalThis` in a
Script that does not declare it, and a well-known symbol key.

A plain read of a name the global object lacks (`globalThis.x`) changes too: it answers `undefined`, as node does, where
the base aborted. `tests/issue-7608-globalthis.test.ts` pinned that abort and stopped the merge queue; it now compares the
read with node and pins the abort that is left, the value of an unstored key (`globalThis.f` of a function declaration,
`globalThis.Array`). 16 reads compared with node on the head merged with main `fa8a250c62`: 6 agree, 10 abort, no wrong
answer. A Script without any declaration still aborts on `globalThis.x`.

### Review (2026-12-22, frontend-2)

About 3,100 checks against node: the code holds. Approved after these points:

- **One wrong answer, where the base aborted.** The realm has no `BigInt64Array` and `BigUint64Array` (#8004), so
  `globalObjectEnumeration` does not list them, and `"BigInt64Array" in globalThis`, `Object.hasOwn`, the computed `in`
  and `in Object.create(globalThis)` answer `false` (node: `true`). This agrees with the realm's own
  `typeof BigInt64Array`; adding the two constructors corrects both.
- `readsUndeclaredKeys` is renamed to `readsUnstoredKeys`: it is also set for a declared function's name.
- One more test program: a user symbol, a number and an object with `toString` as keys, an alias of `globalThis`, and an
  ordinary object with a property of a global's name.
