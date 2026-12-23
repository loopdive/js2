---
id: 8038
title: "Prepared IR path: generator objects as realm objects, with suspension-free `if`s in generator bodies (#7848 child C)"
status: done
sprint: current
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/claude-ir-generator-objects"
parent: 7848
related: [7874, 7982, 7850, 7933]
# 2026-12-16 (stage 2): the catalog gains %GeneratorPrototype%'s rows (+37) in `collectionRows`' shape, beside every
# other family's; splitting the catalog's family rows into their own modules is #7976. native-source-objects.ts +2: the
# import and spread of GENERATOR_STORAGE_ROWS, as COLLECTION_STORAGE_ROWS (the rows themselves live beside their carrier).
# 2026-12-16 (review fixes): the catalog's generator rows gain %IteratorPrototype% and the generator-function brand
# (+16 more, the same `generatorRows`); native-source-objects.ts +5: the generator prototype operand of the source
# function initialiser, and the merge beside main's PROXY_ROWS.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8038 — generator objects on the Prepared path

## Problem

1,310 of the 11,794 ES2015 files (`/home/user/lanes/es2015.txt`) sit in `language/{statements,expressions}/generators/`,
`language/{statements,expressions}/class/dstr/gen-meth-*` and `built-ins/GeneratorPrototype/`; 1,724 name a
generator. On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) none of them passes through a generator
object. The previous lane (#7982) named four gates. Probes on main `a68dffe5` (2026-12-16, `.tmp/probe.mts`: one
Prepared program per probe, module goal, no harness) show the order they are met in:

| # | Gate | Where | Measured |
|---|---|---|---|
| 1 | a sync `function*` declaration that is not an export | `capturePresentation`, `src/compiler/ir-program-presentation.ts` | #7982 |
| 1′ | a class generator method | the class selector ("has a generator method") | #7982 |
| 2 | **almost every real body**: the generator producer refuses any `if`, and the dynamic-value legalization turns nearly every dynamic operation (a method call, `typeof`, `?:`, a pattern's checks) into a value `if` (a kind chain) | `prepareLinearSuspendingIrFunction`, `src/ir/async-linear-prepare.ts` | 28 of 31 test262 bodies made exportable (below) stop here; `export function* m(a) { assert.sameValue(a, 23); }` does |
| 3 | a frame value of IR type `string` or a Boolean-branded `i32` | `scalar`, `src/ir/program/prepared-async-frame-layout.ts` | `value N requires an unsupported scalar/domain mapping` |
| 4 | the generator object has no operations: `it.next()` traps in the realm's `[[Get]]` | `js.object.get` (`native-source-objects`): the frame struct is no realm object | Wasm frame `source-objects:js.object.get` |

Correction to #7982 finding 2: a yield-free body is **not** refused by the producer (`gen.start` is its one
suspension; `export function* g(a) { ran = a; }` compiles and stays lazy). The gen-meth bodies stop at gate 2.

The probe for gates 2-3: 21 evenly spaced `language/statements/generators/dstr` files and 31 `class/dstr/gen-meth-*`
files, rewritten so the generator is an export (a method becomes `export function* method`), behind a four-line
`assert` stub (`.tmp/batch.mts`, `.tmp/batch2.mts`). Before this change 28 stop at gate 2; after it 14 do (rest
patterns: a `for.loop` over slots; `if`s that write a slot) and 12 move on to gate 3. The rest are negative tests, the
rewrite's own syntax errors, and other refusals.

## Implementation Plan

This issue lands gate 2 for an `if` that does not suspend. Gates 3, 4 and 1 are the next slices (below); none of
them can yield a test262 pass alone, and gate 4 is a realm family of the size of #7933.

- **Module:** `src/ir/async-linear-prepare.ts` only. The producer outlines each instruction of a state into a derived
  helper (`makeHelper`). `rewriteSuspendFreeIf` admits a value `if` or an `if.stmt` as one such instruction when every
  branch instruction is one the producer already rewrites (`rewriteInstruction`), a nested `if` of the same kind, or a
  `throw`, and no branch reads or writes a slot of the function (the producer's slot aliases hold only in straight-line
  code). A branch that suspends is refused as before (a nested `gen.yield` is no rewritable instruction).
- **Reuse:** `rewriteInstruction` for the branch instructions; `makeHelper` takes the `if`'s outer reads through
  `freeUses` (`collectUses(…, { deep: true })` minus the values the branches define, as `onlyUses` in
  `async-prepare-ir.ts` computes them), which equals the old shallow uses for every instruction without a buffer.
- **Profile:** `SuspensionProfile.suspendFreeIf` is `true` for generators and `false` for async functions: the host
  lane's async producer (`async-prepare-ir.ts`) calls this producer first, and its plans must not change (gc output
  byte-identical).
- **Acceptance.** Correctness: the issue test (below); same-base census of a 200-file generator subset with no
  pass → not-pass; the ES5 sample with no pass → not-pass. Code quality: one parameterised arm for both `if` kinds,
  no copy of the operand rewrite, no second free-use walk beside `freeUses`.

## Implementation Plan — stage 2 (lead decision 2026-12-16: the realm carrier)

Gates 4 and 1 of the table above, and an empty body. Gate 3 (frame values of IR type `string`, Boolean `i32`) is left
for the next slice (below).

- **The generator object is a realm object** (`$RealmGenerator`, a final subtype of the ordinary object, in the shape
  of #7933's `$RealmCollection`): private `[[GeneratorFrame]]` (`anyref`), `[[GeneratorStep]]` (a nullable ref to the
  one step type `(anyref, i32, externref) → (externref, i32)`) and `[[GeneratorDone]]`, brand `REALM_BRAND.generator`,
  [[Prototype]] %GeneratorPrototype%. Every ordinary operation (`typeof`, `Object.getPrototypeOf`, `Object.keys`,
  `instanceof`) works on it unchanged.
  - `src/runtime/wasmgc/values/realm-generator-bodies.ts`: the bodies (create, resume, done), sibling of
    `realm-collection-bodies.ts`.
  - `src/backend/wasmgc/resources/native-realm-generators.ts`: the carrier, the step type, `__realm_generator_create`
    and `GENERATOR_STORAGE_ROWS` (`js.object.generator-resume` / `-done`), sibling of `native-realm-collections.ts`;
    wired in `native-realm.ts` and `native-source-objects.ts` as the collections are, and the kernel's subtype check.
- **The frame:** `FRAME_AUXILIARIES.generator` gains a `step` row, the resume over an untyped frame (a cast and a call),
  so it is reserved, bound, filled and censused as the resume is (`prepared-generator-frame-census.ts` now joins every
  auxiliary). The factory calls `__realm_generator_create(frame, ref.func step)` instead of answering the frame.
  `RESUME_MODE` (`shared/contracts/frame-auxiliaries.ts`) is the one table of the modes the engine and the methods use.
- **Catalog and held-ness:** `%GeneratorPrototype%` with `next`/`return`/`throw` (`generatorRows`, `collectionRows`'
  shape; `constructor` is an initial key that is not modelled, so its read aborts). The family is held where the
  program owns a generator (`HELD_FAMILIES`' `implied`, and a realm exists for such a program), and on the legalization
  side where the native lane's source has a sync generator (`programObjects`' `generatorObjects`); gated like the
  collections' prototypes (`GATED_INTRINSICS`, `familiesOfMethodValue`).
- **The methods:** `src/ir/program/dynamic-generators.ts` (`generatorMethod`): RequireInternalSlot, then the resume in
  the method's mode with its argument, then CreateIterResultObject. Rungs in `heldBuiltinRungs` beside the collections'.
- **Reuse / duplicates removed:** `requireBrand` and `branded` move from `dynamic-buffer.ts` to
  `dynamic-builtin-methods.ts` and replace the collections' copy of the same RequireInternalSlot chain.
- **Admission:** `capturePresentation` admits a sync `function*` declaration that is not an export as a function value
  (an async one keeps its refusal); `lowerFunctionAstToIr` lowers an empty generator body (`emptyVoidBody`).
- **Acceptance.** Correctness: the issue test's Node-agreement cases; same-base census of the generator directories with
  no pass → not-pass; the ES5 guard with no pass → not-pass. Code quality: every new module is the sibling of the
  collections' in the same shape; no second RequireInternalSlot chain; the step is an ordinary frame auxiliary, not a
  side channel.

## Implementation Plan — review fixes (fresh-context review 2026-12-16: FIX-FIRST)

The review found four of the 18 claimed passes false (`Object.getPrototypeOf(g)` answered `Function.prototype` and
`g.prototype` was `undefined`, so `….prototype.next.call({})` threw only by reading a property of undefined), silent
wrong answers on the prototype chain and the tag, and a compile-time crash on a non-finite constant.

- **Generator functions** (`function-object-lowering.ts`, `source-function-object-bodies.ts`): a sync generator
  declaration's constructor kind is `FUNCTION_CONSTRUCTOR_KIND.generator` (`KIND_GENERATOR`). The source function
  initialiser gives it its own `prototype` (writable, not enumerable, not configurable), an ordinary object that
  inherits %GeneratorPrototype% and has no `constructor`, marks it not a constructor, and brands its bag
  `REALM_BRAND.generatorFunction`.
- **Generator objects** (`realm-generator-bodies.ts`): `gen.start` carries the generator's own function object, read
  from its module home (`generatorHome`, `generator-selection.ts`; every sync generator declaration gets a home in
  `declarationsReadAsValues`); the plan's start suspend hands it out, and `__realm_generator_create(F, frame, step)`
  runs OrdinaryCreateFromConstructor: `Get(F, "prototype")` at each call, %GeneratorPrototype% when that is not an
  object.
- **Catalog** (`generatorRows`): %IteratorPrototype% (partial shape; its `constructor` and helpers abort) is
  %GeneratorPrototype%'s prototype; a generator object's tag is `[object Generator]` (`dynamic-object-tag.ts`), and
  `String(g())` reaches it (`dynamic-value-chains.ts`).
- **What the realm cannot model aborts, never answers.** An ordinary object cannot link to `Function.prototype` in
  this realm, so %GeneratorFunction.prototype% is not modelled: `Object.getPrototypeOf(g)` and a `constructor` lookup
  past a generator function's bag abort on the brand (`abortIfGeneratorFunction`), as does
  `Object.prototype.toString` of a function while the generator family is held. @@toStringTag reads abort on
  %GeneratorPrototype% (and on `Function.prototype`'s chain), @@iterator reads on %IteratorPrototype%.
- **Non-finite constants** (`async-linear-prepare.ts`): a `const` that is not canonical plan data (NaN, ±Infinity)
  is outlined into a helper like any other instruction instead of being inlined into the plan.
- **Structure:** `programObjects` takes an options object (`codeStrictness`, `generatorObjects`); one shared
  `isSyncGeneratorDeclaration` (function declarations only, the shape the path admits); `[[GeneratorDone]]` stays,
  with the reason in `realm-generator-bodies.ts` (the frame's completed state sits behind its per-function type,
  which only the step can cast to).
- **Acceptance.** Every review probe agrees with Node or aborts (pinned in the issue test); the 309-file generator
  census with no pass → not-pass; the full 1,200-file ES5 guard with no pass → not-pass.

## Tests

`tests/issue-8038-ir-generator-objects.test.ts`. Review fixes: the prototype chain and descriptors against Node
(`getPrototypeOf(g()) === g.prototype`, `instanceof`, distinct per-function prototypes, %IteratorPrototype%, own
`next` on %GeneratorPrototype% only, no `constructor` on `g.prototype`, a reassigned `g.prototype`), the
`[object Generator]` tag through `Object.prototype.toString` and `String`, the TypeError through
%GeneratorPrototype%, the aborts (`Object.getPrototypeOf(g)`, `g.constructor`, `Object.prototype.toString.call(g)`,
%GeneratorPrototype%'s `constructor`, an iterator helper) and a NaN constant in a body. Stage 2: `next`/`return`/`throw` against Node (laziness, results, a
`throw` into a suspended generator, `return` before the start, the shared prototype, no own keys), the TypeError of a
receiver that is no generator, and an empty body. `tests/issue-7874-prepared-generator-admission.test.ts` follows the
lifted refusals; `tests/issue-3518-native-realm-requirements.test.ts` lists the three native methods. Stage 1: the producer outlines a value `if` and an `if.stmt` as one helper
each; refuses a branch that writes a slot or yields; the helper's parameters are the `if`'s outer reads; the async
profile refuses the same `if` (synthetic IR); a Prepared program whose exported generator branches on dynamic values
compiles and its call stays lazy; a branch that writes a local is refused by the producer's name.

## Next slices

Stage 2 landed gate 4 (the realm carrier, as decided) and gate 1 for non-exported sync declarations. Open:

1. **Gate 3 — frame values beyond the scalars.** `frameLayout` maps every plan value to a scalar `ValType`. A
   Boolean-branded `i32` can map to `i32` (tried: the frame dispatcher then needs the `i32` signature reserved), and a
   native `string` needs the lane's string ref type from the backend. About 29 of the census' remaining refusals
   (`value N requires an unsupported scalar/domain mapping`).
2. **%GeneratorFunction.prototype%.** The realm's ordinary objects cannot have a function object as [[Prototype]],
   so `Object.getPrototypeOf(g)`, `g.constructor` and `Object.prototype.toString.call(g)` abort. Modelling it needs a
   prototype link from an ordinary object to `Function.prototype`, or a function-kind carrier for it. The census'
   `next/name.js`, `return/name.js`, `return/property-descriptor.js`, `throw/length.js`,
   `this-val-not-*.js` and `default-proto.js` reach %GeneratorPrototype% through it and abort.
3. **Generator methods and expressions** (instance, static, object literal, `function*` expressions) on the same
   frame; `yield` used as an expression value; `for-of` over a generator.
4. ~~A non-finite constant crashes the producer~~: fixed by the review round (outlined into a helper).
5. Control flow **around** a `yield` and slot writes in branches stay with the structured splitter of #7848.

## Result (2026-12-16)

### Stage 1

Same-base census runs, `scripts/ir-census/prepared-census.mts --harness real --jobs 1`: base = the clean worktree of
main `a68dffe5`, branch = this issue on that base.

| Measurement | Base | Branch | pass → not-pass |
|---|---|---|---|
| 200 evenly spaced ES2015 files of the 1,310 above (`.tmp/subset.txt`) | 184 compile_error, 16 skip | identical statuses and refusal texts | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`), **first 155 of 1,200 only**; base = `s5-main.jsonl` (main `a68dffe5`), `s5.jsonl` for its missing rows | 132 pass | 132 pass (4 child crashes under memory pressure re-run alone: all pass) | 0 |

The ES5 run was cut at 155 files: the shared box ran at load 33-38 on 4 cores, about 3 files a minute, and its
other runs were killed for memory. The full sample remains to be run before the PR. By construction no ES5 file can
change: the new arm runs only under the generator profile, which only a `function*` owner reaches, and `freeUses`
equals the old shallow use list for every instruction without a buffer, the only ones the async profile admits.
As planned, no test262 status changes: every subset row stops at gate 1 or 1′ before the producer runs. The yield of
this slice is the probe above (14 of 28 bodies past gate 2) and is realised only with gates 3, 4 and 1.

### Stage 2

Same base (main `a68dffe5`, `/home/user/wt-base`), `--harness real --jobs 1 --timeout-s 240`. Generator subset:
every second file of the 617 in `language/statements/generators`, `language/expressions/generators` and
`built-ins/GeneratorPrototype` (309 files).

| Measurement | Base pass | Branch pass | pass → not-pass |
|---|---|---|---|
| `built-ins/GeneratorPrototype` (31) | 0 | 8 | 0 |
| `language/statements/generators` (133) | 0 | 10 | 0 |
| `language/expressions/generators` (145) | 0 | 0 | 0 |
| Generator subset total (309): base 267 compile_error, 41 skip, 1 fail | 0 | 18 (229 compile_error, 41 skip, 20 fail, 1 crash) | 0 |
| ES5 guard, first 200 of `/home/user/lanes/s5.txt` vs `s5-main.fixed.jsonl` | 164 | 164 | 0 |

The 20 branch failures: harness and module-level closures the Prepared path does not own yet, the five
prototype-shape files of slice 2, and one wrong-kind refusal. The crash is slice 4 (a compile-time exception where
base refused).

**Correction (review, 2026-12-16):** 4 of the 18 passes above were false (`next/this-val-not-generator.js`,
`return/this-val-not-object.js`, `throw/this-val-not-generator.js`, `statements/generators/length-property-descriptor.js`):
they threw their TypeError by reading a property of an `undefined` `Object.getPrototypeOf(g).prototype`. They abort now.

### Review fixes

Generator census: the same 309 files, `--harness real --jobs 2 --timeout-s 240`. Base = `/home/user/wt-base`, main
`61a975ed`; branch = this PR after merging main `bf13b13d`. Main moved between the two (#8143 to #8151), so the
delta is not this change's alone; the base has no pass in the subset to lose.

| Measurement | Base | Branch | pass → not-pass |
|---|---|---|---|
| `built-ins/GeneratorPrototype` (31) | 0 pass | 5 pass | 0 |
| `language/statements/generators` (133) | 0 pass | 11 pass | 0 |
| `language/expressions/generators` (145) | 0 pass | 0 pass | 0 |
| Generator subset total (309) | 267 compile_error, 41 skip, 1 fail | 16 pass, 230 compile_error, 41 skip, 22 fail | 0 |
| ES5 guard, all 1,200 files of `/home/user/lanes/s5.txt` vs `s5-main.fixed.jsonl` (`cmp.py`) | 978 pass | 988 pass | 0 (10 won) |

Every one of the 22 branch failures is a run-time abort (`unreachable`), not a wrong answer: the %GeneratorFunction.prototype%
reads of slice 2, closures and harness shapes the Prepared path does not own yet, and `eval`. The 10 ES5 wins come
from main's progress since the guard's base, not from this change.

