---
id: 8083
title: "Prepared IR path: Array.from and Array.of as constructor-generic realm functions"
status: done
assignee: ttraenkler/claude
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8070, 7978, 7933, 7839, 7354]
depends_on: [8070]
---

# #8083 — Array.from and Array.of on the Prepared path

## Problem

On the Prepared whole-program path a read of `Array.from` or `Array.of` was the compile refusal
`Array.from is not reachable on this path yet (#7350 B3bc)`: %Array% was identity-only except for `isArray`. The
TypedArray harness's `makeArray` (behind `makeCtorArg`, `testTypedArray.js`) calls `Array.from`, so every
%TypedArray.prototype% method file that builds its sample through it failed (#8070 counted 24 of its 209 remaining
failures), besides `built-ins/Array/from/**` and `built-ins/Array/of/**` themselves.

Base: branch `claude/ir-typedarray-prototype` (PR #8170, #8070, not yet merged) at d97eba58, which is main 8eec3771
plus #8070. This branch is based on it.

## Implementation Plan

- **Catalog** (`native-realm-catalog.ts`): `ARRAY_STATICS` (`isArray`, `from`, `of`) is the one list of Array's
  native statics: `NATIVE_MEMBERS.Array`, the %Array% row's `identityOnly` keys and the value intrinsics take it.
  The rows existed already (`arrayStatics`); they become native. No new key reaches an ordinary object's chain, so no
  program without `Array` sees a change (the #8070 lesson on `"x" in {}`).
- **Rungs** (`dynamic-prototype-methods.ts`, `builtin-prototype-keys.ts`): `BUILTIN_RUNG_NAMES.arrayStatics` replaces
  the lone `isArray`; one identity rung per static, where the realm holds the Array family. `from` and `of` read
  `this`, so they are not `thisless`.
- **Algorithms** (`dynamic-array-from.ts`, new, beside `dynamic-array-constructors.ts`):
  - `created`: the constructor-generic step — %Array% by identity and any non-constructor make ArrayCreate(len);
    any other constructor is `constructOr`.
  - `arrayFrom`: the mapper check (TypeError before `items` is read), then by the kind of `items`: an object by its
    `@@iterator` (below): `fromIterated` (result constructed without arguments, the length read on every step,
    `length` Set to the count) or `fromArrayLike` (LengthOfArrayLike once, result constructed with it). `undefined` /
    `null` are GetMethod's TypeError; a String (code points) and another primitive are the run-time abort by name.
  - `arrayOf`: the argument count (the caller vector's where called through a value, as `push`), each argument
    defined, `length` Set.
- **IsConstructor / Construct** (`dynamic-function-operations.ts`): `constructOr(b, instr, C, args, otherwise)` reuses
  `new`'s own chain (`constructChain`, `ordinaryConstruct`, bound functions) with the non-constructor arm as a
  parameter; `dynamicConstruct` and `Reflect.construct` pass `new`'s TypeError. `boundConstruct` takes the arguments
  instead of a `dyn.construct` instruction. No second construct path.
- **GetMethod(@@iterator)** (`dynamic-for-of.ts`, beside `defaultIteratedArray`): `iteratorMethodOf` answers "iterate
  by the default iterator, read as an array-like, or abort" from the realm's own walks (`keyPathReaches`,
  `unmodelledKeyPath`) and a guarded Get (`wellKnownSymbolGet`, new in `dynamic-member-access.ts`, which exposes
  `accessSymbolKey`'s aborts for a built-in's own step). A TypedArray (brand, then a walk to %TypedArray.prototype%)
  iterates by [[ArrayLength]] (`arrayLength`, now exported from `dynamic-typed-array-methods.ts`); a walk to
  %Array.prototype% by LengthOfArrayLike.
- **Removes a duplicate, fixes a wrong answer**: the TypedArray constructor's `fromObject` (`dynamic-typed-array.ts`)
  had its own copy of that classification, which read a `Set` as an empty array-like (`new Int8Array(new Set([1, 2]))`
  had length 0). It now asks `iteratorMethodOf`; `listOf` takes the iterated length. `unheldSymbolKeyOwners`
  (`dynamic-symbol.ts`) lists Map.prototype's and Set.prototype's `@@iterator`, which the realm omits, so any read of
  it (`new Set()[Symbol.iterator]` answered `undefined`) is the named abort.
- `namedKey` (`dynamic-realm-calls.ts`): the property key `name` alone; `getNamed` builds on it.

Acceptance:

- Correctness: `tests/issue-8083-prepared-array-from.test.ts` agrees with Node on Array.from over Arrays (holes, an
  array grown by the mapper), array-likes (a length changed by the mapper), TypedArrays and functions; the mapper's
  `this` and arguments; the TypeErrors; constructor, bound-constructor, non-constructor and detached `this`;
  CreateDataPropertyOrThrow's TypeError; Array.of. A generator, a program's iterator, a String and a Set are aborted
  by name.
- No ES5 pass lost on the 1,200-file sample; no pass lost on the subset; #7933, #7978, #8070 tests pass.
- Code quality: one constructor-generic step for both statics, one Construct chain shared with `new`, one
  GetMethod(@@iterator) classification shared with the TypedArray constructor (whose copy is removed).

## Result

Measured 2026-12-16, census `scripts/ir-census/prepared-census.mts --harness real --jobs 2`, on a loaded shared box.
Base = d97eba58 (the #8070 branch this one is based on), branch = this change on it. Subset: every file of
`built-ins/Array/{from,of}`, `built-ins/TypedArray/{from,of}`, `built-ins/TypedArrayConstructors/{from,of}` and every
third of `built-ins/TypedArray/prototype/**` (646 files, `.tmp/census.txt`). ES5 base = the sample's census on main
a68dffe5 (`/home/user/lanes/s5-main.fixed.jsonl`).

| Set | Files | Base pass | Branch pass | Pass → not pass |
| --- | --- | --- | --- | --- |
| `built-ins/Array/from` | 47 | 0 | 16 | 0 |
| `built-ins/Array/of` | 16 | 0 | 13 | 0 |
| `built-ins/TypedArray/{from,of}`, `TypedArrayConstructors/{from,of}` | 115 | 0 | 0 | 0 |
| `built-ins/TypedArray/prototype/**`, every 3rd | 468 | 63 | 63 | 0 |
| ES5 sample `/home/user/lanes/s5.txt`, whole | 1,200 | 978 | 988 | 0 |

The ten ES5 gains are main's commits between a68dffe5 and the base (the same ten #8070 reports), not this change.

The TypedArray method files no longer stop at `Array.from`, but none passes yet: 157 of the 161 that end in a thrown
exception are the BigInt directories (ES2020, no BigInt TypedArray in the realm); the others stop at the harness's
iterable constructor argument (`new TA(iterable)` with a program's iterator: 18), the call of a buffer-family getter
through a value (17) and the methods #8070 left unmodelled (`slice`, `filter`, `map`, `set`, `subarray`, …).

Refused by name, still failing in `built-ins/Array/from`: a program's iterator (`iter-*`, 17: the iterator protocol
with IteratorClose has no lowering in the legalization yet), a String's code points (`from-string`), an ArrayBuffer
(its prototype is identity-only), descriptor reads of %Array%'s own keys (`Array.from-descriptor`, `of.js`: the row
stays identity-only), cross-realm and global-object files, and front-end refusals (`arguments` beyond its length).

IteratorClose on an abrupt mapper or define (§23.1.2.1, IfAbruptCloseIterator): the default array iterator's `return`
lies on %IteratorPrototype%'s chain (no program reaches %ArrayIteratorPrototype%), so the step runs under a catch
(`attempt`) that rethrows the error where HasProperty(%IteratorPrototype%, "return") is false (Object.prototype where
the program holds no generator) and is otherwise the named abort `Array.from closing an iterator whose \`return\` the
program defined`: calling it needs the iterator object, which this lowering never builds.

Review follow-ups (fresh-context review, verdict FIX-FIRST, all fixed in this PR):

- `defaultIteratedArray` (for-of's GetIterator precondition, `dynamic-for-of.ts`) is expressed through
  `iteratorMethodOf` instead of repeating its walk. For-of thereby iterates an ordinary object that inherits the
  default array iterator (`Object.create(Array.prototype)`, which it aborted on) and throws GetIterator's TypeError for
  an object or function without `@@iterator` (which it aborted on); a TypedArray stays the named abort (the front
  end's step reads `length` by [[Get]], the TypedArray iterator by [[ArrayLength]]). ES5 has no for-of; the guard
  census below is unchanged.
- `wellKnownSymbolGet` no longer repeats the identity-only walk and the %Array.prototype% walk `iteratorMethodOf`
  already made: `accessSymbolKey`'s unheld-owner guard is its own function (`unheldOwnersGuard`), and the Get passes
  the owners it settled.
- Array.from of a Number or a Boolean stays the named abort: its answer (`[]`) needs a read of the wrapper
  prototype's chain for `@@iterator` and `length`, which is the same slice as a String's.

Next slices: (1) the iterator protocol (GetIterator, IteratorStep, IteratorClose on abrupt completion) for a program's
iterator, shared by Array.from and the TypedArray constructor; (2) %TypedArray%.from / of over the same
`iteratorMethodOf` and `constructOr` (TypedArrayCreate needs the realm constructors' [[Construct]] through a value).

Test: `tests/issue-8083-prepared-array-from.test.ts`.
