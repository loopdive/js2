---
id: 8334
title: "Object spread and object rest elements on the Prepared path (CopyDataProperties)"
status: done
completed: 2026-12-22
pr: 8396
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: object-rest-spread
goal: ir-full-coverage
sprint: current
related: [7354, 7928, 8113, 8005, 8159]
assignee: "ttraenkler/claude-es2018-rest-spread"
# 2026-12-21: +1 line net. The spread arm's call replaces a refusal (+1), the new module's import adds one (+1), and
# the member chain's last arm, unreachable once a spread is lowered, is removed (-1). The operation itself lives in
# src/ir/objects/copy-data-properties.ts.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Object spread and object rest elements on the Prepared path

ES2018 added `{...source}` in an object literal and `{a, ...rest}` in a binding or assignment pattern. Both run one
specification operation, CopyDataProperties (§7.3.26): list the source's own keys, and for each enumerable one that is
not excluded read its value and define it on the target as an own data property. The Prepared whole-program path
refused both at compile time, in three places:

- `ordinary descriptor spread requires CopyDataProperties` (object literal, `from-ast.ts`);
- `object rest element in a dynamic destructuring pattern` (`dynamic-binding-pattern.ts`);
- `class … has an object rest element in a parameter pattern` (`parameter-entry-bindings.ts`, a second predicate
  that only existed to announce the refusal of the walk above).

## Implementation Plan

Measured before the change, 2026-12-21, origin/main f7a235c5be, test262 b363f29d3c, IR path, standalone
(`scripts/run-test262-vitest.sh` with the 261-file list of ES2018 files whose official error names one of the three
refusals): 0 of 261 pass (217 compile errors, 44 run-time aborts).

Where the change lives:

- `src/ir/objects/copy-data-properties.ts` (new): `emitCopyDataProperties(builder, target, source, excluded)`, the
  operation written once with the builder, in the specification's order, from operations the realm already has:
  the key list, `Object.getOwnPropertyDescriptor`'s helper for [[GetOwnProperty]], the dynamic member read for
  [[Get]], and `emitDefineDataProperty` for CreateDataProperty.
- `src/ir/program/dynamic-object-statics.ts`: two legalization helpers. `dynamicCopySource` (`COPY_SOURCE_HELPER`) is
  the operation's ToObject: an object is itself, a string its String object through the existing `toObjectOf` where
  the program can make one (`canMakeWrapper`), `undefined` for a source with nothing to copy (`undefined`, `null`, a
  number, a Boolean, a Symbol, a BigInt, an empty string). `dynamicCopySourceKeys` (`COPY_SOURCE_KEYS_HELPER`) is
  [[OwnPropertyKeys]] of that answer through the existing `ownKeyList` (`js.object.own-keys`, the list
  Reflect.ownKeys answers). The descriptor and the value are read from the same answer, so a string's indices come
  from its String object.
- `src/ir/control-flow/counting-loop.ts` (new): `emitCountingLoop`, the counted loop the operation and the array
  pattern's rest element (`arrayRest`) both wrote by hand.
- `src/ir/from-ast.ts`: `lowerOrdinaryObjectLiteral` calls the operation for a spread member instead of refusing.
  With every member kind lowered, the chain's closing refusal ("unsupported ordinary descriptor member") cannot be
  reached and is removed. Net +1 line (the import), granted in the frontmatter.
- `src/ir/bindings/destructuring-pattern-shape.ts`: an object pattern's `rest` is its target, as an array pattern's
  already was (one field for both shapes instead of a Boolean for one). Also `copiesDataProperties(node)`, the
  syntactic predicate of the operation's sites, beside the pattern shapes it reads.
- `src/ir/dynamic/dynamic-binding-pattern.ts`: the object arm stores the rest target from a new object filled by the
  operation, excluding the keys the pattern read. A computed key that may be an object is converted once where it
  is evaluated, in every object pattern (§13.2.5.5), which is before the element's target is evaluated
  (`EVALUATED_KEY_HELPER`, `dynamicEvaluatedKey`: an object's ToPropertyKey; a primitive stays itself, because its
  conversion is not observable and a number key reads an index of a primitive source, which its string does not).
  The rest element compares the keys as property keys (`PROPERTY_KEY_HELPER`, not observable on a primitive). One
  `lowerRest` stores the rest target of both pattern shapes.
- `src/ir/objects/source-plain-objects.ts`: a program with a spread or an object rest holds the Array family (the key
  list is a realm array), by the same predicate.
- `src/ir/dynamic/source-dynamic-contracts.ts`: a spread's source is exempt from the "dynamic value flows into a
  typed context" refusal; CopyDataProperties reads it whatever type the literal lands in.

Reused, not duplicated: `ownKeyList`, `objectStaticHelper("getOwnPropertyDescriptor")`, `dynamicIndexRead`,
`dynamicNamedPropertyRead`, `emitDefineDataProperty`, `createLiteralObject`, `PROPERTY_KEY_HELPER`,
`IR_DYN_LENGTH_OF_ARRAY_LIKE`, and the pattern walk's `lowerTarget` for the rest target (a leaf or a nested pattern,
binding or assignment).

Removed: `refuseObjectRest`, and `holdsObjectRest` with its arm in `entryBindingRefusal` (the duplicate predicate).

Acceptance:

- Correctness: the 261 files, re-measured; no file of the regression sample (ES2018 passing files and ES5/ES2015
  object-literal, destructuring, Reflect, Proxy and `Object` static files that pass on main) stops passing.
- Code quality: one implementation of CopyDataProperties with three callers' worth of syntax (spread, binding rest,
  assignment rest) reaching it through two call sites; no new realm kernel body, no host import; `from-ast.ts` grows
  by one line; no refusal predicate is left that restates what the walk can lower.

## Result

Measured after the change, same list, same day:

- Vitest runner (`scripts/run-test262-vitest.sh`, the official tool, run `20261221-221106`): 250 of 261 pass.
- Lock-free census (`scripts/ir-census/prepared-census.mts --harness real`): the same 250 of 261.
- Regression sample, same vitest run: 852 of 852 files that pass on main still pass (220 ES2018 passing files; 632
  ES5/ES2015 files on object literals, destructuring, `Object` statics, Reflect, Proxy, calls and for-in).

After the review fixes (2026-12-21, branch with origin/main merged, lock-free census
`scripts/ir-census/prepared-census.mts --harness real`): 252 of 261 pass. The regression sample: 582 pass, 270 skipped
by the census (negative tests), 0 non-pass. 205 files with a computed key in an object pattern (found by grep): 112
pass, 24 skipped, 69 non-pass, each of the 69 already non-passing on main (`all-nonpass.json` of the same day).

The 9 that remain, by cause (census `abort`/`detail` per file; the table's first run counted 11):

| Files | Cause | Owner |
| --- | --- | --- |
| 3 | A proxy source: the realm has no `ownKeys` trap ([[OwnPropertyKeys]] of a proxy is the abort `call of a Proxy`, also for `Reflect.ownKeys(proxy)` on main) | Proxy lane |
| 0 | A nonempty string source in a program that makes no String object: named abort (a program that can make String objects copies the indices; an empty string copies nothing). Admitting String objects in every program with a spread would add the String-object guards to all of them. The two cluster files with a string source pass since the review fixes | open |
| 0 | An arguments object as a source in a program that holds no Symbol: its `Symbol.iterator` key has no kind arm (also `Reflect.ownKeys(arguments)` on main). No file of the cluster | #8354 |
| 2 | A Symbol source: the copy runs, then `rest instanceof Object` traps in a program that holds a Symbol (reproduced without rest or spread) | separate defect |
| 2 | `const rest; ({...rest} = {})`: an assignment-pattern target that is a `const` is refused (`const-write`), independent of rest | separate defect |
| 2 | `obj-rest-valid-object.js` (assignment and for-of): `assignment to undeclared identifier "a"` with `propertyHelper.js` in the program; the same statements without the harness file compile and pass. Cause not identified | separate defect |

Not measured: files outside this list that use object rest or spread but stop earlier at another refusal (async
generators, private names): their first error names something else.

## Review, 2026-12-21

Adversarial review verdict: NOT MET, narrowly. Answers:

1. Computed key converted only before a rest: fixed. `propertyKey` always converts; the parameter is gone.
2. `{...arguments}` traps without a Symbol in the program: reproduced, cause not local (kind admission, also
   `Reflect.ownKeys(arguments)` without any spread): #8354. Tested for a program that holds Symbol.
3. String sources: fixed as far as the program allows. The String object is used where the program can make one; an
   empty string copies nothing everywhere; a nonempty string elsewhere is the named abort. The comment is corrected.
4. Duplicate counted loop: `emitCountingLoop`, used by both.
5. `copiesDataProperties` moved to `destructuring-pattern-shape.ts`.
6. Inlined operation: follow-up #8355.
7. `parent` instead of `e.parent`: fixed.
8. Rest-target wrapper written twice: `lowerRest`.
9. Tests added: key converted once, symbol keys in a rest, the typed-context exemption, `arguments`, a null-prototype
   source, an own `__proto__` key, string sources.

### Re-check, 2026-12-21: one blocker

A. Always converting a computed key to a string broke patterns without a rest on a primitive source
(`var {[1]:b=9}="x"`). Fixed: the key is evaluated with `EVALUATED_KEY_HELPER`, which converts objects only; a key
whose type proves a primitive is not passed through a helper at all and stays a constant to its reader. Tested.

B. In a generator the key's `toString` ran more than once. With the fix for A the pattern forms convert once,
including the form with a `yield` before the rest (tested). The non-pattern forms the reviewer named (`{x:1}[k]`,
`{[k]:1}` in a generator) are main's and not this change's; main 2617b76536 restricts `rematerializes`
(`src/ir/async/async-linear-prepare.ts`) to constants for this reason.

Measured after the re-check fix (2026-12-22, head with origin/main merged, `scripts/run-test262-vitest.sh`, runs
`20261222-003321` and, for the 48 files that hit the compile timeout under machine load, `20261222-005537`): 252 of
261 cluster files, 851 of 852 files of the regression sample (the last one timed out twice and passes in the
lock-free census), 136 of the 205 computed-key files with the same 69 non-passing as before. No file that passed in
run `20261221-231453` stopped passing.

### Second re-check, 2026-12-22: one blocker

A and B are resolved; the non-pattern forms of B convert once on main and here.

A spread or rest of a TypedArray copied nothing (`Object.keys({...new Uint8Array([5, 6])})` was empty):
`TYPED_ARRAY_ACCESS` (`native-realm-buffers.ts`) had no row for `js.object.own-keys`, so `Reflect.ownKeys(t)` answered
an empty list on main too. Fixed: the row makes it the same run-time abort as `Object.keys(t)`; an empty TypedArray
aborts as well. Listing the indices is #8174, which names these shapes now. Tested.

`toPropertyKey` and `dynamicEvaluatedKey` differed only in the kinds they keep: both call `keyKeeping`.
