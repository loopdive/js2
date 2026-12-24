---
id: 8679
title: "Prepared path: the global object holds the built-ins a program names beside it"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: global-object
goal: ir-full-coverage
sprint: current
depends_on: [8551]
related: [7609, 8045, 8143, 8547, 8365]
assignee: "ttraenkler/session-f"
---

# #8679 — `verifyProperty(this, "Map", …)` on the Prepared path

## Problem

A program that reads, writes or deletes a built-in as a property of the global object, by a key it passes along with
that object, aborts (`unmodelled:%GlobalObject%`):

```js
verifyProperty(this, "Map", { value: Map, writable: true, enumerable: false, configurable: true });
```

Every `prop-desc.js` of a global in test262 has this form. #8551 stores all built-ins on the global object where the
program reads it by a computed key, and aborts for a write, because a bare `Map` reads the realm's built-in without
asking the object. `verifyProperty` writes and deletes the property, and holding all names costs about 25 s of compile
time and 0.9 MB with the test262 harness.

**A wrong answer that existed before.** `JSON` and `Function` are stored on the object in every program that holds them,
and a write or delete by a computed key through an alias was not seen: `typeof JSON` answered `object` after
`delete g[k]`. 4 of 6 probe programs gave a wrong answer (2026-12-23, head `0e5ae2ba`).

## Implementation Plan

### Measurements

51 files name a global beside the global object (48 of them in the runner's scope). On `0e5ae2ba` (2026-12-22) 8 of the
51 pass and about 34 abort `unmodelled:%GlobalObject%`.

### Design

1. **Which names are stored:** `src/ir/realm/global-names-by-key.ts` scans the source for a built-in's name written as a
   literal in the same argument list as the global object, or as the operand of `in` (dropped by the port below). The set decides coverage, not
   correctness: a name it misses still aborts. A member read (`globalThis.Map`) is left out: the test262 runner's
   `$262.createRealm` lists 21 of them in every test, and holding a family for each is the cost of #8551's mode.
2. **Which names are read live:** those of them the program may also write (`mayWriteKey`, the rule the static folds
   already ask). Such a name is not `pristine`, so no fold answers it, and a bare reference reads the global object, as
   the names an `eval` publishes do. A stored name that no code can write keeps its folds, except those of its members,
   since the object lets the built-in escape.
3. **Every other name** on the global object keeps #8551's rule: a write that would replace it aborts. The rule now
   holds wherever the object is held, not only in #8551's mode. This closes the wrong answer for `JSON` and `Function`.
4. **Transport:** `IrModuleInitPlan.globalNames` on the first source, beside `createdProperties`. `native-realm-requirements.ts`
   holds the families and the catalog rows from it.

`programObjects`' `globalNames` becomes `"all"` or a set, so #8551's mode and this one are one parameter of it. The realm still learns the two in its
   own ways: #8551's from the selector the IR uses, the set from the startup plan.

**Simplified on the way:** `createdIn` and `declaredIn` of the Script's global keys are one `globalKeysIn`; the question
whether literal code makes a function value left `programDynamicContracts`; `HELD_GLOBAL_NAME_IDS` is a map by name.

### Which reads are covered

After a write or a delete by a spelled key: the bare name, `typeof` of it, a call, `new`, a method call on it,
`instanceof`, `Array.isArray` and an unresolved reference (ReferenceError). Each is compared with node, `JSON` and
`Function` included.

### Not covered: aborts or is refused, never answers wrongly

- A key that is no literal beside the object, or an alias of the object (`g`): #8551's abort.
- `new Map([[1, 2]])`, `Object.keys(…)` and `new Error("x").message` where the program may write that very name: the call
  goes through the value, which the realm cannot do for these yet.
- `"JSON" in this` after a delete: a miss of any catalogued key aborts, as before.
- `globalThis.Map` as a member read, as before.
- A Symbol key: `Symbol.iterator in globalThis` aborts (node: false), as before. The same find answers it as any key the
  object lacks.
- A script-level `var Map = …` beside a read or write of `"Map"` on the object: refused. The `var` and the object's
  property are one binding in the language and two homes here (`scriptVarOfRealmGlobal`).

### Acceptance criteria

- The 48 files: before and after on the same main; no loss in the ES5 files of `language/identifier-resolution`,
  `language/statements/variable` and `built-ins/global`.
- No program answers other than node; the four wrong answers above are gone.
- A program that does not name the global object compiles to the same bytes.
- **Code quality:** one scan in one module, one parameter of `programObjects` for both modes, no function over its size limit without a
  grant, no second rule for "may this name be written".

## Result

2026-12-23, official runner (`TEST262_COMPILER_PATH=ir`, standalone, two workers), both sides on main `50895073` with
PR 8599's head `8286b877` merged in; the only difference is this change.

| Files | Before | After | Lost |
|---|---|---|---|
| 48 that name a global beside the global object | 8 | 39 | 0 |
| 102 ES5 files of `language/identifier-resolution`, `language/statements/variable`, `built-ins/global` | 78 | 78 | 0 |

By edition (classifier `scripts/generate-editions.ts`; files without an edition tag have a row of their own):

| Edition | Files | Before | After |
|---|---|---|---|
| ES5 | 6 | 4 | 6 |
| ES2015 | 11 | 0 | 11 |
| ES2020 | 3 | 0 | 1 |
| ES2021 | 3 | 0 | 1 |
| ES2027 | 3 | 0 | 1 |
| ES2017, ES2023, ES2025 | 3 | 0 | 0 |
| no edition tag | 19 | 4 | 19 |

The 9 that stay: `Atomics` (PR 8541), `BigInt64Array` and `BigUint64Array` (the BigInt lane), `WeakRef` and
`FinalizationRegistry`, `DisposableStack` and `AsyncDisposableStack`, `Iterator`, `ShadowRealm`: the realm of this base
does not have the built-in, or for `Iterator` not as a value.

- `scripts/prepared-byte-identity.mts`, 805 programs: identical bytes before and after.
- Compile time of the files that pass on both sides: 261 s before, 269 s after, one run each on a shared machine; no
  difference that this measurement could prove.
- Tests of issues 7609, 7372, 8045, 8143, 8414 and 8551: the same 19 failures with and without this change.

**Review (2026-12-23, fresh context, about 230 programs against node).** It found one class of wrong answers this change
brought: `var Map = 5; typeof Object.getOwnPropertyDescriptor(this, "Map").value` answered the built-in's type, because
the `var` has a home of its own. Before the change it aborted. The program is refused now, also for a var in a pattern,
and also for `globalThis[k]` of #8551, which had the same wrong answer without this change. The review's programs show
no wrong answer any more. Also changed: tests for a stored name no code writes, a check that the plan names only
built-ins the realm can hold, no walk of a source that spells neither `this` nor `globalThis`.

After the fix the 48 and 102 files were run again (same figures, none lost), and the 56 files Session C listed on
PR 7526: the 28 whose built-in the realm has pass. Of the others, 17 wait for global functions and URI functions as
properties (PRs 8298 and 8563), 10 for built-ins the realm does not have yet, and `built-ins/global/property-descriptor.js`
for the property `globalThis` itself.

## Port onto the global object's key table (2026-12-24)

Main had rebuilt what this change was written on: (#8718) the keys of the global object are a table the kernel walks,
planned by `globalKeyPlans`. So the design keeps its rules and moves:

- `GlobalObjectKeys.builtins` (`"all"` or the spelled names) and `live` replace `holdsNames`. The kernel aborts a write
  of every stored built-in that is not live, wherever the object is held.
- `IrModuleInitPlan.globalNames` comes from `globalKeyPlans`, on the first source of the program's own.
- `HELD_GLOBALS` is a map by name.
- The refusal of a script-level `var` of a stored name is one condition in `varOfRealmGlobalRefusal`, which already
  walks the Script's `var`s. A `var JSON` beside `globalThis[k]` aborts at run time, as on main (#8551).
- A bare read of a live name always asks the object, also where only literal dynamic code could write it.
- `"Map" in this` stores nothing any more: the key table answers it, and storing made programs refuse that main runs.

**Cost, found by the review of the port:** a program that passes the global object and a built-in's name to one call, and
has a write by a computed key anywhere, reads that name live. A form listed under "Not covered" then stops
(`f(this, "Date"); q[k] = 1; new Date()`), also where the write never reaches the global object, which main answers.
`var Map = 5; f(this, "Map")` is refused even if `f` does not use the object. Each stop is by name, none a wrong answer.

**After the port** (2026-12-24, `TEST262_COMPILER_PATH=ir`, standalone, both sides on main `02a5f47f6e`), 175 files: all
45 that pass the global object and a built-in's name to one call, and every second one of `identifier-resolution`,
`statements/variable`, `global-code` and `built-ins/global`. Main passes 116, this change 151; none is lost.
`scripts/prepared-byte-identity.mts`: 805 of 805 programs identical.
