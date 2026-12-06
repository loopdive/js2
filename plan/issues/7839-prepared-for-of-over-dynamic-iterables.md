---
id: 7839
title: "#7354: for-of over a dynamic iterable on the Prepared path (arrays and strings)"
status: in-progress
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
related: [7354, 7377, 7285, 7831, 7106]
assignee: "ttraenkler/T-main-red"
origin: "2026-12-06 #7831 slice 2 classification; id reserved by the lead for ttraenkler/T-main-red"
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

## Implementation Plan

**Shape: the #7377 for-in arm, not `forof.iter`.** Making `forof.iter` work on Prepared would need a provider field
threaded through its lowering, the hard-coded close, component dependencies, the physical plan, runtime demands and
verify, for an instruction no lane runs today. It stays for a later user-iterator slice, which must also add
IteratorClose on throw.

1. **Resolver plan** (`src/ir/from-ast.ts` resolver interface, next to `dynamicForInPlan`):
   `dynamicForOfPlan?(): { iterator; step; value } | null`, three intrinsic refs. Only the Prepared native-lane resolver
   (`src/ir/source-dynamic-contracts.ts`, beside the for-in plan) supplies it. The ordinary resolver omits it, so a
   dynamic iterable keeps its refusal there: gc and ordinary standalone output are unchanged by construction.
2. **from-ast arm** (`src/ir/from-ast.ts`, `lowerForOfStatement`): a `dynamic` arm before the refusal,
   `lowerForOfDynamic`, beside `lowerForInStatement`: `rec = call iterator(v)`; a loop whose condition is
   `call step(rec)`; the body opens with `x = call value(rec)` into a slot bound `asType: irDynamic()`. Refused by name
   when the plan is absent, for a pattern head, and for a `return` in the body (as today). The dynamic head binding and
   call-result checks the for-in arm already has are factored into one helper both arms call, not copied.
3. **Runtime contracts** (the existing manifest → `ordinary-object-callables` → `native-source-objects` pattern), with
   one new body module `src/runtime/wasmgc/values/iterator-record-bodies.ts` built from the kernel get, length and
   brand pieces:
   - an **array**, only while both `%Array.prototype%[@@iterator]` and `%ArrayIteratorPrototype%.next` are unmodified
     and the array has no own `@@iterator` (the #7826 fixed-mark discipline; lead, 2026-12-06): an index record; `step`
     re-reads LengthOfArrayLike each time, as the ArrayIterator does. Either one modified → the named abort;
   - a **string**: steps by code point;
   - `null`, `undefined`, or a primitive with no `@@iterator`: TypeError, as the spec says;
   - any other object (own or inherited `@@iterator`, an array with an own `@@iterator`): the named run-time abort,
     never iteration, until a slice that calls user iterators and closes them.
   The array and string records have no `return`, so no close is needed in this slice.

**Acceptance — correctness.**
- A new `tests/issue-7839-prepared-dynamic-for-of.test.ts` agreeing with node (run with node's answer and with a wrong
  one): an array through a dynamic carrier; holes; an array grown and shrunk inside the loop; `break` and `continue`; a
  string with astral code points; `null`/`undefined`/a number → TypeError; an object with its own `@@iterator`, an
  overridden `Array.prototype[Symbol.iterator]` and an overridden `%ArrayIteratorPrototype%.next` → each the named
  abort, never a wrong answer.
- test262 on the Prepared path: the 26 module-init tests above re-measured (each moves or names its next stop); no ES5
  pass → not-pass; the 121 measured together with #7285.
- gc byte-diff (`scripts/byte-diff-corpus.mts --corpus sample`) and `scripts/prepared-byte-identity.mts` identical
  outside programs that had this refusal.

**Acceptance — code quality.**
- One loop shape for dynamic for-in and for-of (shared head-binding helper); no second iterator protocol beside
  `forof.iter`; no host import; nothing in `select.ts`.
- The new body module holds only the iterator record; it reuses the kernel get, length and brand bodies.
- from-ast.ts is over its LOC budget: the arm's growth is kept to the arm and the shared helper, and any grant is
  argued in this frontmatter. A fresh adversarial review before release.
