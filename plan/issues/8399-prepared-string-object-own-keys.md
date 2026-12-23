---
id: 8399
title: "Prepared IR path: own keys of a String object and of a string in Object.keys, getOwnPropertyNames and defineProperties"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es5
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7561, 7710, 7350, 7574]
---

# #8399 — Own keys of a String object and of a string on the Prepared path

Cluster `C-string-object-keys` of the ES5 residue (6 files): `built-ins/Object/keys/15.2.3.14-1-3`, `-5-15`,
`-5-16`, `-6-3`, `built-ins/Object/getOwnPropertyNames/15.2.3.4-1-5`, `built-ins/Object/defineProperties/15.2.3.7-2-7`.

## Problem

Each file aborts at run time in `__js_value_unsupported_at` (`TEST262_COMPILER_PATH=ir`, `--target standalone`),
with one of two reasons:

- `Object.keys(new String("xyz"))` (5-15, 5-16, 6-3): "an own-property operation on a String object with a key that
  may be an index". `ownKeyList` (`src/ir/program/own-property-guards.ts`) puts the enumerable own-key list behind
  `unlessStringObject`, written (#7561) when the kernel's own-key walk read stored entries alone. Since #7350 B3c the
  kernel lists a String object's virtual indices first (`buildBuiltinFunctionOwnKeys`) and its `findOwn`, which the
  descriptor read of the walk uses, answers them (`stringVirtualOwn`); `Object.getOwnPropertyNames` of a String object
  already relies on both. The guard is stale.
- `Object.keys('abc')`, `Object.getOwnPropertyNames("abc")`, `Object.defineProperties(obj, "")` (1-3, 4-1-5, 7-2-7):
  "Object.keys of a string: needs the String object's own properties". The string arm of `ordinaryObjectStatic`
  (`src/ir/program/dynamic-object-statics.ts`) aborts instead of ToObject, although the legalization already has the
  conversion (`toObjectOf`, `dynamic-object-constructors.ts`) and the realm's wrapper carries the own properties.

## Implementation Plan

Modules and what each reuses:

- `src/ir/program/own-property-guards.ts`, `ownKeyList`: an enumerable list needs no guard at all (every key a
  partial intrinsic lacks is a non-enumerable built-in, as `OWN_KEY_LIST_PARTIALS` already states on the realm side);
  any other list keeps `unlessUnheldOwnKey`. The `unlessStringObject` doc names what still reads stored entries
  alone: a define of an index key, an element read of an array-like. Its `indexed` arm answers in the abort's place
  where an index property settles the operation (a properties map).
- `src/ir/program/dynamic-object-statics.ts`, `ordinaryObjectStatic`: one local `byConverted` over the existing
  `byKind` gives the statics that read their argument's own properties (`keys`/`getOwnPropertyNames`,
  `getOwnPropertyDescriptor`) the same string arm: ToObject into the String object, then the object arm over it, where
  the program may hold String objects or the argument is always a string (its only kind, as a literal's); the run-time
  abort otherwise. The String object never leaves the operation, so the program obtains no String.prototype by it, and
  `ProgramObjects` is unchanged: the realm holds the wrapper because the emitted code makes one.
  A string as the properties map of `defineProperties`/`create` needs no String object: with characters it is ToPropertyDescriptor's TypeError (its first
  own key is the enumerable index 0, whose value is a string), and `""` defines nothing. A String object there is
  answered alike. The three hand-written `kind === "string"` abort branches go away (duplicate removed).
- `src/ir/program/dynamic-object-constructors.ts`: `heldObjectOf`, beside `toObjectOf`: ToObject where the program may
  hold the object. It replaces the pair `toObjectOf` + `canMakeWrapper` that `arrayLikeObject`
  (`dynamic-array-like.ts`) and `objectPrototypeMethodTest` (`dynamic-builtin-methods.ts`) wrote by hand.
- `ordinaryHasProperty` (`dynamic-object-statics.ts`): a constant index key's miss is an answer also where the program
  may hold String objects. The exception dated from when the realm lacked a String object's index properties, and would
  have turned `"0" in {}` into an abort in a program that merely spells `Object.keys("ab")`.
- `src/ir/objects/source-plain-objects.ts`: no change. (The first version added the String wrapper to `wrappers` for a
  literal argument there; the second review showed what that costs, see Review.) A string only known at run time stays
  the honest abort, to be widened when a run shows its yield.

No runtime (`src/runtime`, `src/backend`) change: the native own-key walk and descriptor read already serve
String objects.

Acceptance:

- The six cluster files pass on the Prepared path; no pass → not-pass among the neighbours, before/after on the same
  base: every `es5id`/`es6id` file of `built-ins/Object/keys` (50) and `getOwnPropertyNames` (37), of
  `defineProperties` every `15.2.3.7-0-*`, `-1-*` and `-2-*` file (the argument checks, the properties map among
  them) and every sixth other one (123 in all), every tenth of `String/prototype` (77): 287 files
  (`.tmp/neighbours-sampled.txt`). The whole directories (785 files) ran at ~8.5 s a file on this box (load 25), so
  the three directories are sampled where they test descriptor records, not the receiver.
- `tests/issue-8399-string-object-own-keys.test.ts`: each program agrees with node in a fresh realm and fails with its
  last check inverted; the abort for a computed string in a program without String objects is asserted by name.
  `tests/issue-7710-object-keys.test.ts` loses its "aborts for a string" case (now an agreement).
- Quality: one string arm for the own-property reads (no per-static abort branch); ToObject behind the held wrapper
  written once (`heldObjectOf`); `ordinaryObjectStatic` stays under the 300-line function ceiling.

Measured baseline (local IR standalone run on this box, origin/main 14342e0bf5, 2026-12-22 00:28–00:44 UTC,
`benchmarks/results/sok-before-results-sok-before.jsonl` and `sok-before2-…`): 0 / 6 pass, each
`unreachable [in __js_value_unsupported_at()]` (15.2.3.14-6-3 hit the 30 s compile timeout in the first run and failed
the same way with a 120 s one).

## Results

Local IR standalone runs on this box (`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`, quickjs), 2026-12-22.
Base bundles: origin/main 14342e0bf5 (first pair) and c5609537b1 (this branch's base, in a detached base worktree);
after bundles: this branch.

| Set | Base | Before | After | Artifacts (`benchmarks/results/`) |
| --- | --- | --- | --- | --- |
| Cluster, 6 files | 14342e0bf5 | 0 pass (each `unreachable [in __js_value_unsupported_at()]`) | 6 pass, again after merging main 23f541439f | `sok-before-*`, `sok-before2-*`, `sok-after-*`, `sok-after2-*` |
| Cluster, 6 files | c5609537b1 | 0 pass (the same abort) | 6 pass | `sok-before3-*` (base worktree), `sok-after3-*` |
| Neighbours, 287 files | 14342e0bf5 | 271 pass, 14 fail, 2 compile_error | 277 pass, 8 fail, 2 compile_error | `sok-nb-before-*`, `sok-nb-after-*` |

Pass → not-pass among the neighbours: none; the six verdicts that change are the cluster files, fail → pass. The 10
neighbours that fail before and after are unrelated (`%GlobalObject%` unmodelled, `Array` not in scope,
`.toString(...)` on f64, String.prototype methods).

Checks on c5609537b1: typecheck, biome, prettier; `tests/issue-8399-string-object-own-keys.test.ts` (5) and
`tests/issue-7710-object-keys.test.ts` (3) pass. On 23f541439f also `tests/issue-7561-wrappers.test.ts`,
`tests/issue-7574-own-property-names.test.ts`, `tests/es5-standalone-vec-key-enumeration.test.ts` and
`scripts/equivalence-gate.mjs` with `SHARD=1/8` (no new equivalence regressions).

After the review (2026-12-22, main cf1d8e8887 merged; 397 files: the cluster, the 287 neighbours, the reviewer's 72
files, `language/expressions/in/*` and six more `create` / `defineProperties` files; `sok-rv-*`): 351 pass, 23
compile_error, 22 fail, 1 compile_timeout. The cluster passes (6 of 6). Against the base runs (`sok-nb-before-*` on
14342e0bf5, the reviewer's `rv2-before-*` on c5609537b1) no pass → not-pass; besides the cluster,
`built-ins/Object/create/properties-arg-to-object-non-empty-string` and
`built-ins/Object/getOwnPropertyDescriptor/primitive-string` go fail → pass. The 38 files without a base run fail only
in the 13 that use private names or a generator result, which the path refuses to compile.

`tests/issue-7574-object-value.test.ts` has four failing pins ("what the slice leaves out"); the same four fail on main
cf1d8e8887 without this branch.

After the second review (2026-12-22, main f1df84e337 merged; the 397 files above and
`built-ins/Object/getOwnPropertyNames/non-object-argument-valid`; `sok-rv3-*`): 352 pass, 23 compile_error, 23 fail; the
cluster 6 of 6. Against `sok-rv-*` no verdict changes but one compile_timeout that is now its known fail, against
`sok-rv2-*` (47 files) none. The reviewer's 306 programs on this branch and on main f1df84e337: 195 agree with node here,
and none that agrees on main is lost.

## Review

Adversarial review of a215100f97: no blocker, no major, six minor findings, all fixed. A constant index key's `in` miss
no longer aborts where String objects may be held; a string or String object as a properties map answers its TypeError;
the literal test unwraps parentheses and documents why a non-literal reserves nothing; `heldObjectOf` replaces three
copies; the nested ternary in `defineAll` and the check that could not fail are gone.

Second review, of 5adc579690: the six fixes hold; one new minor finding, a regression against main 1182c0c7e6. A
string literal at `keys`, `getOwnPropertyNames` or `getOwnPropertyDescriptor`, executed or not, made the program one
that can obtain String.prototype (`wrappers`), and a write of a built-in member name to a primitive string
(`s.toString = f`, `s.valueOf = 3`) is the run-time abort in such a program (#7350 B3b-2). Fixed at its cause: the source
scan reserves nothing any more (`convertsStringLiteral` and `READS_STRING_OBJECT` are gone,
`source-plain-objects.ts` is main's again), and `byConverted` makes the String object where the argument's only kind is
string.

Remaining limits: a string only known at run time (a script-level `var s = "ab"; Object.keys(s)`, or `Object.keys` called
through a value) in a program that makes no String object is the named run-time abort, as on main. A write of a built-in
member name to a primitive string still aborts where the program holds String.prototype for another reason (it spells
`"ab".charAt(0)`), as on main; that is #7350 B3b-2.
