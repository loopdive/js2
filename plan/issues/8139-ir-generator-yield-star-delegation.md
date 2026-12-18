---
id: 8139
title: "Prepared IR path: yield* delegation in a generator (GetIterator, then inner next/throw/return inside the state graph)"
status: done
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
related: [7850, 8109, 8125, 8128, 8137]
depends_on: [8137]
loc-budget-allow:
  # 2026-12-18: `lowerYieldStar` reads the lowering context (`demoteToLegacy`, `coerceReturnValue`, the
  # function-object host), so it sits beside `lowerYield`; the mechanism itself is in `dynamic-iteration.ts`.
  - src/ir/from-ast.ts
func-budget-allow:
  # 2026-12-18: `programObjects` is the single source walk that records every program fact; `delegatesYield` is one
  # more fact of that walk (+3 lines: its flag, its test, its field). A second walk only for it would cost a pass.
  - src/ir/source-plain-objects.ts::programObjects
---

# #8139 — `yield*` in a generator on the Prepared path

## Problem

After #8137 the Prepared generator producer took `try`/`catch`/`finally` apart, but a `yield*` had no plan form: from-ast
emitted `gen.yieldStar` (the retired host-buffer generator's instruction) and the producer refused the whole generator
(`the generator producer cannot represent its body`), its run-time abort. In an object or class generator method the
refusal was program-wide (a compile error).

Measured on #8137's branch (`49752364e`, on main `74f2d64ee`), 2026-12-18, `prepared-census.mts --harness real --jobs 1`
over #8137's subset (`.tmp/subset.txt`, 111 ES2015 files: every one that defines a generator, uses `yield` and contains
a `try` or a `yield*`): of the 49 files with a `yield*`, 0 pass, 46 fail, 2 compile errors, 1 skip. No other file of
`es2015.txt` contains a `yield*`.

## Implementation Plan

Inside the state graph and the iterator protocol that exist (no parallel generator path):

1. **IR** (`core/dialect/js.ts`, `builder.ts`): no new instruction kind. `gen.yield` gets an optional
   `delegation: { receivedSlot, modeSlot }` (and `emitGenYield` an optional argument; the builder's `emitGenYieldStar`
   goes): GeneratorYield(innerResult) — `next` answers the inner result object as it is — and how the generator was
   resumed is written to the two slots (the value sent and its `RESUME_MODE`), which `stateSlotsOf` reports. The kind
   count, the kind-neutrality verdicts and the dialect list stay as they are.
2. **From-ast** (`from-ast.ts` `lowerYieldStar`, `dynamic-iteration.ts` `delegateDynamic`): next to `iterateDynamic`,
   `delegateDynamic` opens the operand's iterator (`IR_DYN_ITERATOR_OPEN`), then loops: `IR_DYN_ITERATOR_DELEGATE`
   calls the inner `next`/`throw`/`return` as the generator was resumed, and while its result is not done
   `gen.delegate` yields it. After the loop, a `return` resumption returns the done result's value from the generator
   (`emitEarlyReturn`, so enclosing `finally` blocks run). The operand goes through the same `preparedIterable` gate as
   `for-of`'s dynamic arm: the carrier (`dynamicStoreOperand`), where a primitive is boxed so that GetIterator's kind
   dispatch answers for it as it does for `for-of`.
3. **State graph** (`suspending-state-graph.ts`, `suspending-try-regions.ts`): a delegating `gen.yield` is a yield
   suspend (`delegated: true`, set by `GENERATOR_SUSPENSION`) protected by a handler of its own (`delegate`, beside the
   `try` regions) whose catch entry and return entry (created under the outer handler) write the received value
   and the mode `throw`/`return`, as the resumed state writes `next`; all three continue at one exit. A slot that no
   write reached on a path reads as its type's default, unless a loop or `try` region writes it without holding it at
   its head (then the read still refuses).
4. **Protocol** (`program/dynamic-iterator-record.ts`, `program/dynamic-iterator-protocol.ts`): the DELEGATE helper
   picks the step by mode (`byMode`, over the generic `byCode` that `byFamily` now uses too): `next(received)` on a
   protocol iterator (and the indexed walk for a pristine default iterator), `throw`/`return` via GetMethod with the
   spec's fallbacks (a missing `throw` closes the iterator and throws a TypeError; a missing `return` answers a done
   result of the received value). `defaultIteratorMethod` is shared with `closeDefaultIterator`. OPEN writes the walk
   index for every family. A default iterator's `throw`/`return` that the program defined on its chain is the run-time
   abort with the delegation's own detail (`… delegating to an iterator whose \`return\` the program defined`).
5. **Frame and realm** (`frame-auxiliaries.ts` `STEP_COMPLETION`, generator frame engine, `realm-generator-bodies.ts`,
   `dynamic-generators.ts`): a delegated suspend completes the step with `delegated` (2); only in programs that contain
   a `yield*` (`ProgramObjects.delegatesYield`) does the generator's `next`/`throw`/`return` ask
   `js.object.generator-delegated` and answer that value as it is instead of wrapping it in an iterator result.

Refused by name: a `yield*` off the Prepared lane or in a program that does not iterate by protocol (`yield* outside the
iteration protocol`); a `yield*` under `noEarlyReturn` (`yield* across iterator cleanup`); an operand with no dynamic
carrier (`dynamic iterable operand … has no dynamic carrier`). Such a refusal is its owner's run-time abort
(`abort-bodies.ts`): a generator declaration's or expression's. In an object or class generator method the owner is the
enclosing function, or, at top level, none: the program is refused (as on base, for every generator-body refusal). A
`yield*` of a primitive is no longer a refusal: `var o = { *bad() { yield* false; }, ok: 3 }` and
`class C { *bad() { yield* 1; } }` compile (base: compile error), and calling them reaches GetIterator, whose Number or
Boolean arm is the run-time abort (`iteration over a number`), as `for-of`'s is: the spec's TypeError needs that arm to
know no @@iterator was defined on the primitive's chain, which is shared with `for-of` and left to its own change.

Acceptance criteria:

- Correctness: Node agreement (`tests/issue-8139-ir-generator-yield-star.test.ts`) over generators, arrays with holes,
  strings with astral characters, Sets, user iterators: the inner return value, identity of the result object, `next`
  arguments, `throw`/`return` forwarding and their fallbacks, an inner `finally`, abrupt protocol results, a `yield*` in
  a loop; a plan-shape pin of the delegated suspend and its handler.
- The subset gains with 0 pass→not-pass; the 1,200-file ES5 guard has 0 pass→not-pass.
- Programs without a `yield*`: TS output byte-identical on gc/standalone/wasi; Prepared generator programs without a
  `for-of` byte-identical.
- Code quality: no new IR instruction kind (a field on `gen.yield`), so no switch arm is added anywhere; the delegation
  is one more suspend in the state graph and one more helper beside OPEN/STEP/CLOSE in the dynamic iterator record; no
  second iteration mechanism; `byFamily` and `byMode` share `byCode`; `doneResult` is the one CreateIterResultObject(v,
  true) helper (the iterator objects' `exhausted` uses it); `ProtocolMethod` names the protocol's methods everywhere;
  `dynamicNamedPropertyRead` asks only for a builder, so both callers share it.

## Result

Tests: `tests/issue-8139-ir-generator-yield-star.test.ts` (8 tests: 1 plan-shape, 5 Node-agreement, 2 run-time
aborts by detail). Updated pins:
`tests/issue-{7850-generator-producer,7874-prepared-generator-admission,8123-ir-dstr-generators,8125-ir-generator-control-flow,8128-ir-generator-cfg}.test.ts`.

Subset (#8137's 111 files, `prepared-census.mts --harness real --jobs 1`, base `49752364e` vs this branch,
2026-12-18):

| files | base pass / fail / CE / skip | branch pass / fail / CE / skip |
| --- | --- | --- |
| 49 with `yield*` | 0 / 46 / 2 / 1 | 47 / 1 / 0 / 1 |
| 62 others | 54 / 0 / 4 / 4 | 54 / 0 / 4 / 4 |
| all 111 | 54 / 46 / 6 / 5 | 101 / 1 / 4 / 5 |

`cmp.py`: `common 111 base pass 54 new pass 101 won 47 lost 0`. The one fail is `yield/star-in-rltn-expr.js`, a
`yield*` of a Boolean: after the review fixes it reaches GetIterator, whose Boolean arm is the run-time abort (before
them, the `yield*` refused by name). Rerun after the review fixes (merge of #8137's `aa4741b0a`, 2026-12-18): the same
101 / 1 / 4 / 5, `won 0 lost 0` against the first run.

ES5 guard (1,200 files, `--jobs 1`): `cmp.py` against the lane's base run (main `74f2d64ee`): `common 1200 base
pass 989 new pass 989 won 0 lost 0`; rerun after the review fixes (2026-12-18): the same, `won 0 lost 0`.

Byte identity (base `49752364e` vs branch): 4 TS programs (two with a `yield*`) × gc/standalone/wasi and 2 Prepared
generator scripts are identical. A Prepared program with a `for-of` over a dynamic value changes by OPEN's index write
(e.g. 89,892 → 89,868 bytes).

Size and speed (standalone, unoptimized, min of 3 runs, `.tmp/perf.mts`, 200k values): a generator in a `for-of`
63,375 → 63,387 bytes (OPEN's index write), 37.5 → 37.4 ms; the same driven by `next()` 58,193 → 58,193 bytes,
47.4 → 46.7 ms; the same through an outer `yield*` aborts on base and runs in 107–120 ms on the branch (80,995
bytes: the delegation helper and the protocol's `throw`/`return` steps).

Follow-ups:

- [#8140](./8140-retire-ir-gen-yieldstar.md): the `gen.yieldStar` instruction and its host-buffer lowering
  (`lower-generic.ts`, `runtime/generator-support.ts`) were already unreachable on main (nothing sets
  `generatorBufferSlot`) and now have no producer either; retiring them changes the kind-neutrality baseline.
- A Number's or Boolean's GetIterator (`byIterableKind`, shared with `for-of`) is the run-time abort, not the spec's
  TypeError, where the program may have defined @@iterator on its chain; `yield* 1` meets it as `for (x of 1)` does.
- A refusal inside an object or class generator method is owned by the enclosing function (`abort-bodies.ts`), so at
  top level it refuses the program; generator methods as refusal owners are their own change.
