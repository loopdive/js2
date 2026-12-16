---
id: 8049
title: "Prepared: a typed local, result or consumer that receives the dynamic value widens instead of aborting"
status: done
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: m
feasibility: hard
reasoning_effort: max
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [7687, 7354, 7375, 7144, 8050, 8055, 8056]
# 2026-12-16: +13 lines in from-ast are the irreducible wiring of the widening into lowering: the shared
# `widenedLocal` predicate, its use by the three i32-pure-name sites, and the ToNumber arm of `coerceReturnValue`.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Widen, do not abort, when the dynamic value reaches a typed slot

## Problem (measured)

On the Prepared path, ordinary ECMAScript accumulator loops abort the whole function at run time. Example:

```js
export function run() {
  var sum = 0;
  for (var i = 0; i < arr.length; i++) sum += arr[i];
  return sum;
}
```

The pieces involved:

- `sum` is typed f64 from its initializer.
- `arr[i]` lowers to the dynamic carrier.
- The store is refused: `ir/from-ast: assignment to "sum" (f64) got dynamic`, or for `+=`
  `compound assign RHS has no numeric carrier (got dynamic)`.
- The function becomes an abort body, which reaches `unreachable` when called.

Measured 2026-12-16 on main `90928f3`, `benchmarks/suites` as type-stripped JS (see #8046):

- **16 of the 21 failing benchmarks** refuse first here:
  - 11 on a dynamic store into an f64 local (`sum`, `count`, `total`, a captured `sum`);
  - 5 on `a dynamic value flows into number without a conversion (ReturnStatement)`.
- The Acorn npm-compat driver needed `checksum += Number(parse(...).body.length)` for the same reason.

`ToNumber` at the store would be wrong for `=` and `+=`: `+` concatenates when either operand becomes a string, so
`sum` must be able to hold the dynamic value. Only the ToNumeric compounds (`-=`, `*=`, …) store a number.

## Why it is a chain

#7687 (`src/ir/source-dynamic-locals.ts`, `src/ir/source-dynamic-provenance.ts`) widens a local only when a store
is *evidently* dynamic. The rule is fail-closed: an element or member read out of a value the checker types is "no
evidence". So `sum += arr[i]` keeps `sum` typed, and from-ast refuses the store.

An experiment, not committed, made the locals' store question `may-carry` instead of `evident`
(`(write) => storeCarries(write, "may-carry")` in `sourceDynamicProvenance`). Same corpus:

1. The local refusals disappear.
2. 9 of the 11 benchmarks that compiled before the crash below now refuse one layer later. `run`'s result is
   typed number (the propagated unannotated result), and the widened `sum` flows into it:
   `a dynamic value flows into number without a conversion (ReturnStatement)`.
3. A compiler invariant fires on `mixed/fibonacci`, which **passed before the experiment**:
   `PreparedIrProgramInvariantError … i32.trunc_sat_f64_s operand must be f64, got externref`
   (`src/ir/program-middleend-ir.ts:67`). A consumer still assumes f64 for a now-widened value.

So the widening must cover all three: locals, unannotated function results, and every consumer that reads a widened
value as f64. Widening locals alone regresses programs that pass today.

## Implementation Plan

There is one rule: a store widens a local when, **as its function shows**, the stored value may be the dynamic value.
It is #7687's fixpoint with its question widened from `evident` to `in-function`. No second mechanism was added.

### Why the uncommitted trial broke push-pop, sieve and fibonacci

The trial answered the locals' stores with the program-wide `may-carry` question. That question reaches a local
identifier through provenance's own `localCarries` memo, which counts a question met again while it is being answered
as dynamic. So a self-cycle such as `i = i + 1` widened every counter. The fixpoint has to stay the authority on
locals: `in-function` answers a local identifier with `locals.carries`, the least-fixpoint answer, and never with the
fail-closed memo.

### The rule (`src/ir/source-dynamic-provenance.ts`, question `in-function`)

A value may be the dynamic value in its function when:

- the checker types it `any`;
- it reads a dynamic parameter, a declaration's (the parameter contract) or, new, a closure's (its all-dynamic
  `sourceDynamicClosureSignature`);
- it reads a local the fixpoint widens;
- new: it is the realm's value (`isRealmValue`): an array literal (on this lane always the realm's,
  `preparedRealmLiteral`) or a function value. An object literal is not: a data-only one's member reads are planned
  typed (`preparedOrdinaryPropertyRead`), so they keep their local f64.
- new: it is what the dispatcher answers (`dispatcherResult`), which is either:
  - a member or element read of a receiver that may be the dynamic value (or of the ambient `this`), or
  - the result of a method call whose receiver the checker's type does not describe. A described receiver is a binding
    with a syntactic annotation, or a pristine built-in global such as `Math`. `s.substring(1)` on an inferred string
    goes through the dispatcher.

Program-wide answers (a script `var`'s home, a source function's result) still do not widen a local. ToNumeric
compounds (`-=`, `*=`, `++`, …) keep `write.kind === "numeric"`, store a number, and never widen.

**A against R, measured.**

- **A:** every member or element read, and every method call result, may carry.
- **R:** the receiver-based rule above. "B" (only reads whose lowered value can be the carrier) reduces to R once the
  receiver decides.

| | Suite (JS form) | Suite (TS form) | check:prepared-bytes widened locals | test262 s1 (300) |
|---|---|---|---|---|
| main | 3/24 | 1/24 | 36 | 276 pass |
| A | 13/24 | 3/24 | 36 (0 new) | identical verdicts to main |
| R | 13/24 | 3/24 | 36 (0 new) | see Result |

The two rules give the same suite numbers. A is rejected because it breaks #7687's established typed programs:

- `Math.sqrt(x)`, `s.length` on an annotated `s: string`, and `Math.abs` in a loop widened.
- Their typed returns were then refused, and the typed-store rows of `issue-7687` were boxed.

R keeps every one of those typed.

### Results (`src/ir/source-dynamic-contracts.ts`)

The unannotated-result contract already follows a widened local through its `carries` query, as the issue expected.
The remaining refusals were at function boundaries the presentation types as number:

- **The return into a host-called number result.** This covers an `export function run(): number` entry and a bench
  `run` the presentation calls as a primitive. `returnLands` admits it when the declaration is host-called
  (`dynamicLane` undefined) and `primitiveSignature(...).result === "number"`. from-ast's `coerceReturnValue` converts
  the carrier with `emitDynToNumber`, the same lowering as unary `+`. BigInt is refused as unary `+` refuses it. This
  is the boundary ToNumber the issue requires. The exported entry keeps its primitive signature.
- **The concise body of an arrow is its returned value** (`landsInCarrier`). With closure parameters now carrying, an
  arrow `(a, b) => a + b` returns the carrier into its all-dynamic signature.

### Consumers (`src/ir/i32-pure-bitwise.ts`, `src/ir/from-ast.ts`)

The `i32.trunc_sat_f64_s operand must be f64, got externref` invariant came from `computeI32PureNames`:

- `detectI32LoopVar` marks a `for` counter i32-pure without looking at the body's writes.
- A widened counter (`for (var i = 0; …) i = src[i]`) then reached the bitwise leaf as externref.

`computeI32PureNames` now drops every local the resolver widens. `widenedLocal` is the one predicate shared with
`lowerVariableDeclaration`'s `widenDynamic`, so the consumer and the slot cannot disagree. Every other consumer
already reads a `dynamic` value through the dynamic path.

## Result

Regression test: `tests/issue-8049-prepared-dynamic-widening.test.ts`. It covers:

- accumulators over a parameter array, a local array, and a mixed `[1, "2", 3]` that concatenates;
- a `forEach` closure parameter;
- a string method result;
- a widened `for` counter read by `&` and `|`.

Each one runs with no abort body and agrees with Node. The test also checks that the ToNumeric compounds keep their f64
slots, and that a bench `run` reached through a TS entry `run(): number` converts at the boundary.

Measured on main `8705b0ba` against this branch, wasmgc standalone, Prepared:

**Suite (`benchmarks/suites`)**

- JS form: **3/24 → 13/24**. push-pop, fibonacci and sieve still pass.
  - Newly passing: indexOf, forEach, csv-parse, matrix-multiply, concat-short, split, replace, case-convert,
    substring, trim.
  - All 16 abort bodies on this cause are gone (11 dynamic stores into f64, 5 `flows into number (ReturnStatement)`).
- TS form: 1/24 → 3/24, with no regressions.
- After merging main `d9e2f117` (which carries the `.repeat` fix): **15/24**. concat-long and string/indexOf also
  pass now; string/includes is left on `js.closure.call`.

**What still fails in the suite, none of it on this cause**

| Cause | Benchmarks | Owner |
|---|---|---|
| `.repeat` | concat-long, indexOf, includes | #8055 |
| `js.closure.call` | reverse, text-search, startsWith-endsWith | #8056 |
| Run-time trap in a `__call_fn_method_N` dispatcher | sort-i32, map-filter, reduce, find | #8056 family |
| A builtin called through a method value | slice | |

**`check:prepared-bytes` (805 programs)**

- **0 locals newly widened.** The widened-local log is the same set of 36 on main and on the branch, under rule A as
  under rule R.
- Two rows changed: 228 and 233. Each returns `id(3)` / `n = id(1)` through an exported `main(): number`. They were an
  abort body and now return through ToNumber.

**test262 (IR path, standalone)**

The sample has 876 ES5 files: 300 targeted at member, element and compound-assignment stores, plus 600 random (300
`language`, 300 `built-ins`, seed 8049), deduplicated.

- Verdicts are identical: main 801 pass / 47 compile_error / 28 fail; branch the same.
  - In the first branch run, one test (`ident-name-keyword-accessor.js`) was a `compile_timeout` while a gc corpus
    job ran beside it. Re-run alone, it passes.
- The widened-local set is identical over all 876 (192 = 192).
- Rule A over the 300-file targeted slice also matched main exactly.

**Other checks**

- JS-host (gc) output: `byte-diff-corpus` with STRIDE=100 shows 562/562 rows with the same status and sha256.
- Gates: loc-budget, func-budget, coercion-sites, oracle-ratchet and dead-exports pass. The from-ast growth of +13 is
  allowed above.
- Not measured: the Acorn driver without its `Number(...)` workaround (not in this tree).

**Updated tests (the boundary now converts instead of refusing)**

- `issue-7354-d1`: the typed-result-of-main refusal rows became a ToNumber test.
- `issue-7354-t`: the caught-value refusal now goes through an internal `number` function.
- `issue-7685`: an exported function returning a dynamic value converts, annotated or not.

**Pre-existing failures, identical on main:** `issue-7354-h` ×3, `issue-7354-h2-*` ×16, `issue-7354-u-prelude` ×1,
`issue-7687` ×2.

### Adversarial review (fresh context, given the diff and this plan)

The review was asked to prove the goal not met. It returned five findings:

1. **The ToNumber arm in `coerceReturnValue` is unconditional.** Rebutted with evidence. Before, a carrier reaching
   an f64 result fell through unconverted to invalid IR, so the arm changes only returns that could not compile.
   Selection still decides: the flow rule refuses every return into `number` that `returnLands` does not admit. The
   reviewer's shapes were probed (an annotated-parameter arrow, an annotated-result closure, a class method in a
   script): each is refused on main and on the branch by its own earlier rule, or returns JS's value. The gc output
   is byte-identical.
2. **The conversion is in the body, so an internal caller of a host-called number export sees ToNumber.** This is
   acknowledged and left open. The value differs from JS only where the checker's `number` is false at run time, and
   those functions were abort bodies before. The real fix is a dynamic result with the conversion in the export
   wrapper: #8050 (non-entry exports) and a follow-up for the entry. BigInt literals are refused at select before
   they reach this boundary.
3. **An object literal made its members carry, boxing an f64 local** (`n = o.x`). Fixed: object literals left
   `isRealmValue`. The test pins `picked:f64`.
4. **The closure-parameter callback could throw** (`sourceDynamicClosureSignature` refuses a `super` method). Fixed:
   the non-throwing predicate `allDynamicClosure` answers provenance, and the signature keeps the refusal. The
   reviewer's shape did not reproduce an escaped throw. The test row pins its abort to its owner.
5. **Destructuring and for-of stores do not widen.** Left open below. These are not regressions: main and the
   branch abort them alike (`for-of init shape unexpected`).

After fixes 3 and 4:

- the suite is still 15/24;
- the area tests pass, apart from the pre-existing failures listed above;
- check:prepared-bytes is row-for-row the same as before them;
- on the 300-file targeted test262 slice, 277 pass / 12 compile_error / 11 fail, against main's 276 / 12 / 11 + 1
  compile_timeout (the same load-sensitive test, which passes here).

### Left open

- **Destructuring and for-of stores** (`[s] = arr`, `for (s of arr)`). Under `in-function`, `element` and
  `property` writes answer false. They should answer the same question of their iterable or object.
- **Internal callers of a host-called number declaration** see its ToNumber. This needs a dynamic result and a
  conversion in the export wrapper (#8050, then the entry).

- **A module-global receiver** (`src[0]` where `src` is a top-level `var`). Its home is a program-wide answer, so a
  local stored from it still refuses.
- **A source function's call result** (`sum += f(i)` with `f` unannotated and dynamic) stays a program-wide answer.
- **Non-entry exports** (#8050). The bench `run` is a host-called number declaration here: it converts at the
  boundary, and does not get a native lane.
