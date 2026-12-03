---
id: 7746
title: "Prepared path: OrdinaryToPrimitive's receiver is its own kind (narrow its built-in method tests)"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7732, 7684]
---

# OrdinaryToPrimitive's receiver is its own kind

## Problem

OrdinaryToPrimitive (`src/ir/program/ordinary-to-primitive.ts`) is inlined in the object arm and the function arm of
every ToString, ToNumber and `+` of a dynamic value that may be an object. In each inlined copy, the tests of the
realm's conversion methods ask about the receiver: `Object.prototype.toString`'s tag (`objectTagOf`),
`Object.prototype.valueOf`'s ToObject, and `Error.prototype.toString`'s object check. They chain over the receiver's
kinds as the value's kinds (`kinds.kindsOf(object)`), which is every admitted kind. But inside the arm the receiver is
the object being converted, so it can only be that arm's kind: an object or a function.

Each such copy therefore carries dead primitive arms: a tag text per primitive kind, and a ToObject or abort per
primitive kind.

Measured on #7732's acorn proxy (`.tmp/acorn-proxy.mjs 120`, the peeled acorn Script form's first 120 statements
plus `stringToBigInt`), with an uncommitted experiment that narrows the receiver, on the #7732 branch:

| | Binary | Time | Abort sites |
| --- | --- | --- | --- |
| without BigInt, as is | 819,411 B | 62.8 s | 1,640 |
| without BigInt, narrowed | 763,346 B | 60.1 s | 876 |

(One compile each, ±10 % on time.) Most of the abort sites the narrowing removes are the dead arms' "Object.prototype.valueOf of a primitive
whose wrapper the realm does not hold".

## Implementation Plan

- **Module.** `src/ir/program/dynamic-value-chains.ts`, in `conversionBuilders.toPrimitive`.
  - Before handing the receiver to `ordinaryToPrimitive`, the receiver becomes a carried alias whose kinds are
    learned as the arm's own kind (`receiverKind(kind)`: object or function). This is the same narrowing
    `computedAccess`'s `keyAs` makes for a key in one arm of its chain.
  - Every test that reads the receiver's kinds then sees one kind. That covers `objectTagOf` through `tagAnswer`,
    `objectPrototypeMethodTest`'s `receiverKinds` and `errorToString`, with no new parameter in any of them.
- **Reuses.** `kinds.learn` and `carried` (`dynamic-value-types.ts`), the same narrowing idiom as `keyAs`.
- **Removes.** The dead primitive arms of every inlined OrdinaryToPrimitive, and the abort sites they carried.
- **Not changed.** What a conversion method's result is tested for (`isPrimitive`, `answer.primitive`): a method may
  answer any kind. Also the ordinary pipeline and the JS host lane.
- **Bytes.** Every Prepared program with an inlined OrdinaryToPrimitive changes, and shrinks; that is the point.
  The ordinary and gc pipelines do not use this code, so their bytes stay identical.

## Acceptance criteria

1. **Prepared bytes, explained.**
   - `npm run -s check:prepared-bytes`: report the summed bytes over the 804 rows before and after, the number of
     rows that changed, and a table of the largest shrinks.
   - No row's verdict changes: a row that compiled still compiles, a refusal or throw stays the same, and every row
     that ran still runs with the same output.
2. **Ordinary and gc bytes unchanged.** `npx tsx scripts/byte-diff-corpus.mts --corpus sample` is identical.
3. **Acorn proxy.** `.tmp/acorn-proxy.mjs 120` before and after, on main without BigInt. Also full acorn, if it
   finishes here.
4. **Correctness.**
   - The existing ToPrimitive suites pass (OrdinaryToPrimitive, to-primitive, F1, F2, O2b).
   - A new `tests/issue-7746-*.test.ts` uses `agreesWithNode` over the receivers whose arms are narrowed: an object
     with an own `valueOf` / `toString` returning a primitive or an object, a function value, a wrapper, a Date, an
     array, `+`, string concatenation and ToNumber.
5. **Code quality.** The change stays in the one module. It adds no parameter to the conversion tests and no branch:
   the narrowing is one learned alias. No budget grant is expected.
