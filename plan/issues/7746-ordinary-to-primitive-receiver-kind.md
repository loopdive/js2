---
id: 7746
title: "Prepared path: OrdinaryToPrimitive's receiver is its own kind (narrow its built-in method tests)"
status: done
completed: 2026-12-03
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
- **Deviation (2026-12-03): no alias; the call names the converted kind.** The learned alias costs a fresh local and
  a `coerce.to_externref` at every inlined copy, also where the value already holds only the arm's kind. On the
  proving set that grew two rows (445: +8 B, 582: +17 B) and shrank none. Instead `ConversionCall` gains an optional
  `converting: "object" | "function"`, which only OrdinaryToPrimitive's `builtins` sets (`receiverKind(kind)`). One
  helper, `thisKinds(b, call, kinds?)`, gives the kinds the three receiver tests chain over: by default every kind
  the receiver's value may hold, and only `converting` where it is set. `errorToString` and
  `objectPrototypeMethodTest` take the whole `ConversionCall` and call `thisKinds` themselves. `tagAnswer` takes an
  optional `kinds` and forwards it to `objectTagOf`. `rootToString` passes `["object"]` to `tagAnswer`, because only
  an object's chain reaches the root. This adds one field and one optional parameter (to `tagAnswer` and
  `objectTagOf`), not zero as criterion 5 below planned, and no local.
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

## Result (2026-12-03)

Measured against base `.tmp/m46` (fork point `edf1ee04` plus this issue's plan commit).

1. **Prepared bytes.** `check:prepared-bytes` is identical on all 804 existing rows: 750 compile (4,744,024 B in
   total, before and after), 53 refuse and 1 throws. Of the 750, 420 run to completion and 330 throw, with the same
   output per row. No verdict or run result changes.
   - **No existing row changes.** This differs from the plan's "every program with an inlined OrdinaryToPrimitive
     shrinks". In the proving set, no inlined OrdinaryToPrimitive reaches a realm conversion-method test whose
     receiver chain holds more than the arm's kind. Either the program does not hold the Object or Error family, or
     the converted value is admitted only as an object or a function.
   - **New row 804** exercises the narrowing. It is the program of the test "converts one operand that holds
     objects, functions and primitives": it holds the Object family, and `str`, `num`, `add` and `cat` each receive
     an object, a function and primitives. The row compiles and runs to completion on both trees:

     | Row 804 | Binary |
     | --- | --- |
     | base | 60,631 B |
     | head | 57,610 B (−3,021 B, −5.0 %) |
2. **Ordinary and gc bytes.** `byte-diff-corpus --corpus sample` is IDENTICAL: 2,222 identical binaries, with the
   same 522 failures on both trees.
3. **Acorn proxy** (`.tmp/acorn-proxy.mjs 120 without`, one compile each):

   | | Binary | Time | Abort sites |
   | --- | --- | --- | --- |
   | base | 821,393 B | 69.0 s | 1,646 |
   | head | 672,989 B | 51.1 s | 882 |

   This is −148,404 B (−18.1 %) and −764 abort sites.
4. **Correctness.**
   - `tests/issue-7746-ordinary-to-primitive-receiver.test.ts`: 5 tests pass. They cover objects with own
     `valueOf` / `toString` answering a primitive or an object, function values, the three wrappers, a Date's tag, an
     operand that holds objects, functions and primitives (row 804), a plain object and an `Object.create(null)`
     object, through ToString, ToNumber, `+` and string concatenation.
   - An array's ToPrimitive, and a Date's, still aborts at the named site "Array.prototype's toString, which the
     realm lacks", exactly as on base; the file pins that abort.
   - The 52 Prepared suites that touch ToPrimitive, `valueOf` or the object tag: 1,111 pass. The 21 failures (in
     F0, A4, U, O2, #7574, M1, B3e and the two #7609 A1 files) all fail identically on base in this environment.
5. **Gates.** All pass: loc, func, coercion, oracle-ratchet, dead-exports, compiler-boundaries inventory, typecheck,
   lint, prettier and ir-fallbacks. No budget grant is needed.
   - loc was checked against the fork point. Against the newer `origin/main` tip `b20d5160`, loc reports growth only
     in `src/ir/module-bindings.ts`, `from-ast.ts` and `program-source.ts`. This branch does not touch those files:
     the growth is main's own, because the branch is behind that tip.

