---
id: 8334
title: "Object spread and object rest elements on the Prepared path (CopyDataProperties)"
status: in-review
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
  [[Get]], and `emitDefineDataProperty` for CreateDataProperty. Also `copiesDataProperties(node)`, the syntactic
  predicate of its sites.
- `src/ir/program/dynamic-object-statics.ts`: `dynamicCopySourceKeys`, the one new legalization helper
  (`COPY_SOURCE_KEYS_HELPER`): [[OwnPropertyKeys]] of ToObject(source) through the existing `ownKeyList`
  (`js.object.own-keys`, the list Reflect.ownKeys answers), the empty list for `undefined`, `null` and the primitives
  whose wrapper owns nothing, the named run-time abort for a string.
- `src/ir/from-ast.ts`: `lowerOrdinaryObjectLiteral` calls the operation for a spread member instead of refusing.
  With every member kind lowered, the chain's closing refusal ("unsupported ordinary descriptor member") cannot be
  reached and is removed. Net +1 line (the import), granted in the frontmatter.
- `src/ir/bindings/destructuring-pattern-shape.ts`: an object pattern's `rest` is its target, as an array pattern's
  already was (one field for both shapes instead of a Boolean for one).
- `src/ir/dynamic/dynamic-binding-pattern.ts`: the object arm stores the rest target from a new object filled by the
  operation, excluding the keys the pattern read. A computed key is converted once with the existing
  `PROPERTY_KEY_HELPER` where a rest element follows, because the rest compares property keys.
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

The 11 that remain, by cause (census `abort`/`detail` per file):

| Files | Cause | Owner |
| --- | --- | --- |
| 3 | A proxy source: the realm has no `ownKeys` trap ([[OwnPropertyKeys]] of a proxy is the abort `call of a Proxy`, also for `Reflect.ownKeys(proxy)` on main) | Proxy lane |
| 2 | A string source (`{...rest} = "foo"`): the copy needs the String wrapper's index properties (named abort) | follow-up |
| 2 | A Symbol source: the copy runs, then `rest instanceof Object` traps in a program that holds a Symbol (reproduced without rest or spread) | separate defect |
| 2 | `const rest; ({...rest} = {})`: an assignment-pattern target that is a `const` is refused (`const-write`), independent of rest | separate defect |
| 2 | `obj-rest-valid-object.js` (assignment and for-of): `assignment to undeclared identifier "a"` with `propertyHelper.js` in the program; the same statements without the harness file compile and pass. Cause not identified | separate defect |

Not measured: files outside this list that use object rest or spread but stop earlier at another refusal (async
generators, private names): their first error names something else.
