---
id: 7839
title: "#7354: for-of over a dynamic iterable on the Prepared path (arrays)"
status: done
completed: 2026-12-06
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir, backend, runtime
goal: ir-full-coverage
parent: 7354
depends_on: [7354]
related: [7354, 7377, 7285, 7831, 7106, 7847]
assignee: "ttraenkler/T-main-red"
origin: "2026-12-06 #7831 slice 2 classification; id reserved by the lead for ttraenkler/T-main-red"
# 2026-12-06 (implementation): growth, each reason below.
# - src/ir/from-ast.ts +74: `lowerForOfDynamic`, the for-of arm beside its for-in sibling, its dispatch line, and
#   `lowerCountedLoop`, the loop frame both arms now share (extracted from `lowerForInStatement`, which shrinks by it).
#   They use from-ast's private lowering (`LowerCtx`, `lowerStmt`, `bindLocalName`, the loop string-encoding scope); a
#   module of their own would take about five injected callbacks for two callers, the wider seam #7377's review
#   (RV7428) rejected for the same reason.
# - src/ir/builder.ts +3: an `emitCall` overload whose non-null result type answers `IrValueId`, so a caller needs no
#   void check. The new arm uses it, and the two for-in checks this PR moves are dropped; the other 47 `returned no SSA
#   value` checks it makes redundant are folded by #7847.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
---

# for-of over a dynamic iterable on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, front door `prepared-program-required`, standalone),
`for (let x of v)` where `v` is a dynamic value refuses: `lowerForOfStatement` (`src/ir/from-ast.ts`) has arms for a
vec, a string and the host iterator (`forof.iter`), and throws `for-of iterable type dynamic not supported in slice 6`
for anything else.

## Measured payoff (main `ee7d6e59` and nightly run 47597937260 on `aabc9132`, 2026-12-06)

- **121 tests** (114 `built-ins/RegExp/unicodeSets`, 7 `built-ins/RegExp/property-escapes`), unmasked by #7831 slice 1
  (#7892), stop first here, in the harness `regExpUtils.js` `testPropertyOfStrings`. Two local probes on `ee7d6e59`
  edited an uncommitted copy of the harness. With the two `for … of` loops as index loops, all 121 move to the next
  refusal (#7285's dynamic template substitution). With the two failure messages also plain strings, **121 / 121
  pass.** **Dependency:** these 121 need both this issue and #7285; neither alone moves them.
- **26 tests** stop first at this refusal in `<module-init>` on the nightly run (compile_error): RegExp 13, Temporal 9,
  `language/statements` 3, BigInt 1.

Floor: 121 + 26 = 147. Tests stopped earlier by another refusal are not counted.

## What exists (read 2026-12-06 on `ee7d6e59`)

- `forof.iter` runs nowhere today. The ordinary pipeline fails every owner that uses it late
  (`preregisterIteratorSupport`, `src/ir/integration.ts`: "a pure-Wasm Iterator Record path is not available"), and the
  Prepared path refuses it (`src/ir/prepared-component-dependencies.ts`: "forof.iter resolves iterator runtime callables
  without explicit symbolic refs"). Its lowering hard-codes `__iterator` / `__iterator_next` / `__iterator_return` and
  does not close on a throw.
- The Prepared realm holds no iterator: `Array.prototype.values` and `@@iterator` are unavailable in the realm catalog,
  and a dynamic read of `%Array.prototype%[Symbol.iterator]` aborts by name. `src/codegen/iterator-native.ts` is a
  legacy-codegen runtime, unreachable from the Prepared path.
- The sibling to copy is #7377 (for-in over dynamic objects): `lowerForInStatement` asks the resolver for a plan
  (`dynamicForInPlan`) that only the Prepared resolver supplies, as intrinsic refs
  (`irIntrinsicFuncRef("js.object.for-in-keys" | …)`, `src/ir/source-dynamic-contracts.ts`), emits ordinary `call`s in a
  loop, and binds the head as an externref slot with `asType: irDynamic()`. Every Prepared census (physical plan,
  runtime demands, component dependencies) sees `call` targets, so this shape needs no new census arm.
- Reusable pieces: `lengthOfArrayLike` / `indexKey` (`src/ir/program/dynamic-array-like.ts`), the kernel get, length and
  brand bodies, and the `js.object.key-path-unresolved` probe that tells whether a program or the realm overrides a
  key.

## Implementation Plan (revised 2026-12-06, before code)

The first plan (sha `e1d6a8ff`, plus the fixed-mark amendment) proposed a resolver plan with three new runtime
contracts and a new Wasm body module. Reading the legalization layer showed the Prepared path already has every piece
an array for-of needs, so the revision adds no runtime contract and no body module.

**Shape.** `for (x of v)` over a dynamic `v` on the Prepared lane lowers as the ArrayIterator would run it:

```
src = __ir_dyn_for_of_array(v)          // GetIterator's precondition, expanded in legalization (below)
for (i = 0; i < ToNumber(src.length); i += 1) { x = src[i]; <body> }
```

- The bound is re-read on every step and each element is an ordinary [[Get]] (`dyn.member_get` with a Number key),
  exactly what %ArrayIteratorPrototype%.next does (§23.1.5.2.1): holes read `undefined`, an index getter runs, a push
  inside the loop is visited, a shrink ends it.
- `break`, `continue` and labels are the ordinary loop's. No IteratorClose exists to call: the array iterator has no
  `return` method.

**`__ir_dyn_for_of_array`** is a front-end dynamic helper with no runtime declaration, expanded in legalization like
`__ir_dyn_add` and `__ir_dynamic_in`. It lives in a new module `src/ir/program/dynamic-for-of.ts`, one `kindChain` over
the value:

- **object kinds:** the realm's array brand (`js.object.has-brand`, as `Array.isArray` reads it), and
  `js.object.key-path-unresolved(v, %Array.prototype%, @@iterator)`. That check answers "unresolved" only when the walk
  from `v` reaches %Array.prototype% with no own `@@iterator` on the way or on %Array.prototype% itself. The realm
  holds no default `@@iterator`, so any `@@iterator` found was made by the program. Both hold → `v`. Otherwise the
  named run-time abort ("for-of over a value whose @@iterator the realm does not call").
- **%ArrayIteratorPrototype%.next** is unreachable today: the realm makes no iterator object, and a read of
  `[][Symbol.iterator]` already aborts by name (`accessIteratorKey`). So it cannot be modified. A test pins that the
  attempt aborts and never iterates.
- **`undefined` / `null`:** the TypeError (`x is not iterable`), exact by §7.4.2 GetIterator → GetMethod.
- **every other kind** (string, number, boolean, bigint, symbol, a function): the named run-time abort in this slice.
  - A string's code-point iteration is **narrowed out** versus the first plan: no measured test needs it. Every
    measured iterable is an array literal or an array argument, and `printStringCodePoints` runs only on a failed
    assertion.
  - A number's TypeError would be exact only while no program can add `Number.prototype[Symbol.iterator]`. The abort is
    always honest.

**from-ast** (`lowerForOfStatement`): a `dynamic` arm before today's refusal, on the Prepared dynamic lane only
(`functionObjects.onPreparedDynamicLane`). Everywhere else the refusal stays, so gc and ordinary standalone output are
unchanged by construction.
- The loop is `lowerCountedLoop`, the loop frame now shared with the for-in arm (label, body scope and context,
  `emitForLoop`, the string-encoding join), extracted from `lowerForInStatement`.
- The element is bound as a body-level `let`/`const` is (`bindLocalName`): a fresh binding per iteration, which a
  closure captures. (Changed from the first plan's slot typed `asType: irDynamic()`, which a closure could not capture.)
- Refused by name:
  - a `var` head (the function's binding, not a per-iteration one);
  - an iterable that reads the head name, which is in its TDZ there (§14.7.5.6 step 2), a ReferenceError this
    lowering does not raise;
  - a pattern head (as today).
- A `return` in the body is lowered: the array iterator has no `return` method to call. (Changed from the first plan,
  which kept the refusal.)

**Reuses:** `dyn.member_get` (real [[Get]]), `lengthOfArrayLike` (ToLength of `length`), `js.object.has-brand`,
the `@@iterator` key-path walks `unmodelledKeyPath` / `keyPathReaches`, now shared with `accessIteratorKey`
(extracted from it), `js.object.symbol-iterator`, the realm intrinsic %Array.prototype%, `typeErrorAnswer`,
`b.abort`, `kindChain`. **Removes from the first plan:** the resolver plan, three runtime contracts and the body module.

**Acceptance — correctness.** A new `tests/issue-7839-prepared-dynamic-for-of.test.ts` agreeing with node (each row
also run with a wrong answer):
- an array through a dynamic carrier; holes; push and shrink inside the loop;
- `break`, `continue`, a labeled `continue`;
- an inherited index getter;
- `null` and `undefined` → TypeError.

Named aborts, never a wrong answer:
- an own `@@iterator` on the array;
- an overridden `Array.prototype[Symbol.iterator]`;
- an attempt to reach and override `%ArrayIteratorPrototype%.next`;
- a string, a number, a plain object.

test262 on the Prepared path:
- the 26 module-init tests above: each passes or names its next stop;
- the 121, measured together with #7285;
- no ES5 pass → not-pass.

Checks:
- gc byte-diff (`--corpus sample`) and `scripts/prepared-byte-identity.mts` identical outside programs that had this
  refusal;
- acorn M1 and M2 unchanged;
- Node 25.9.0.

**Acceptance — code quality.**
- One counted-loop frame shared by for-in and for-of; one `@@iterator` key-path walk shared with member access.
- One legalization module for the new helper, in the existing helper-dispatch pattern.
- No runtime contract, no host import, nothing in `select.ts`.
- from-ast.ts growth limited to the arm; any grant argued in this frontmatter.
- A fresh adversarial review before release.

## Result (2026-12-06, head `9ed7e614` against main `256584da`)

Measured locally on the Prepared path (`TEST262_COMPILER_PATH=ir TEST262_TARGET=standalone`), 1,490 tests: the 147
the for-of refusal stopped plus every ES5 test that reads for-in (whose loop frame this PR shares).

| | base `256584da` | head `9ed7e614` |
|---|---|---|
| pass | 886 | 1,011 |
| pass → not-pass | | **0** |
| not-pass → pass | | **125** |

The 22 of the 147 still not passing stop at walls outside this issue (Temporal, unannotated closures, non-scalar
globals), each named by its own refusal.

Checks:
- `tests/issue-7839-prepared-dynamic-for-of.test.ts`: 21/21, also on Node 25.9.0.
- `scripts/prepared-byte-identity.mts`: 805 programs, identical.
- gc byte-diff `--corpus sample`: IDENTICAL, 2,226 binaries (2,212 default + 14 wasi), 0 rows differ.
- acorn M1 and M2: 865 checks, run completed, 0 abort bodies; binary sizes 3,674,526 and 5,143,065 bytes.

Narrowings, recorded as planned: a string, any other primitive, a plain object or a user iterator ends at the named
abort "for-of over a value whose iterator the realm does not run"; a `var` head and an iterable that reads the head
name (its TDZ) are refused at lowering.

## Review (two fresh adversarial reviews, then RV)

1. First review: one wrong answer, an iterable reading the head name ran without its TDZ. Fixed by the `readsHead`
   refusal, with two rows.
2. Second review: PASS WITH NITS, no wrong answer; both extractions (`lowerCountedLoop`, the key-path walk) emit IR
   identical to before. Fixed in `9ed7e614`: for-in binds its head like for-of, the two impossible void checks
   dropped, one condition form in both siblings, a `var`-head row. Rebutted:
   - `referencesNamed` also matches a property named like the head (`for (const x of o.x)` is refused): it refuses
     more, never answers wrong. The fix is not trivial in the clean sense: the "identifier is a property name, not a
     binding reference" predicate already exists three times, privately (`array-element-inference.ts`,
     `closure-captures.ts`, `dom-capability.ts`), and a fourth copy here is the duplication the IR rule forbids. It
     belongs in one shared predicate that `referencesNamed` uses, as its own change.
   - Three of the four realm-stop rows pin today's realm limits, not the helper: they still prove no wrong answer, and
     they turn into helper tests when the realm holds those intrinsics.
   - The identity-only branch has no test: no program on this path can build an identity-only object on an array's
     chain yet.
   - The `undefined`/`null` message differs from node's: the spec fixes only the TypeError, which the row checks.
3. RV (on `e7d929ca`): REQUEST_CHANGES for one blocker, `check:compiler-boundaries:inventory` failing on the two new
   modules. Fixed: `src/ir/program/dynamic-for-of.ts` is classified `ir-program` and
   `src/shared/contracts/dynamic-for-of-helper.ts` `foundation`, as their siblings are; the gate exits 0. The
   `o.x` over-refusal nit is rebutted above.
