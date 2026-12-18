---
id: 8130
title: "Prepared IR path: %GeneratorFunction.prototype% as a held realm object, every generator function's [[Prototype]]"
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
related: [8121, 8038, 8123, 8124]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-18 (#8130): +2 lines (vs main da995e6f7): the appended selector of %GeneratorFunction.prototype% and its
  # "appended" comment, the shape of every appended selector; splitting the catalog's family rows is #7976.
---

# #8130 — %GeneratorFunction.prototype% on the Prepared path

## Problem

On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) %GeneratorFunction.prototype% (GFP) is not held:
`Object.getPrototypeOf(g)` of any generator function aborts in the kernel (`abortIfGeneratorFunction`), and so does
every walk that passes it. #8121 left it out because its [[Prototype]] is Function.prototype, a realm *entry* (a
built-in function carrier), while an `$Object`'s `proto` field is typed `ref null $Object`: the realm could not
allocate GFP as a family object.

## Measurement (base)

Family subset, 298 files (`.tmp/fam.txt`): every ES2015 file under `built-ins/{GeneratorFunction,GeneratorPrototype}`
(84), every non-`dstr` file of `language/{statements,expressions}/generators` (169), every 10th `gen-meth` file and
every 15th generator `dstr` file. Base = the clean worktree of main `da995e6f7` (2026-12-18),
`prepared-census.mts --harness real --jobs 2`: 87 pass, 132 fail, 26 compile_error, 53 skip. The first blocker this
family owns:

| n | abort |
|---|---|
| 48 | `native-realm:…:builtins:getPrototypeOf`: [[GetPrototypeOf]] of a generator function (`abortIfGeneratorFunction`) |

## Implementation Plan

Design: **an object linked to a realm entry keeps an unresolved link, and the kernel's parent step answers the entry.**
The `$Object` type is untouched. The realm already knows a null link without the known-null mark (`nullPrototype`)
as an *unresolved* one (the global object's): the kernel's [[GetPrototypeOf]] step aborts on it, and the fast paths
never read past it. GFP is allocated with such a link, and `parentLink` (the one place the kernel reads an ordinary
object's link) answers Function.prototype's entry for it. GFP is identity-only with a partial shape (its `constructor`,
%GeneratorFunction%, is not held), so every fast path that reads `proto` directly (`hinted-data-get`,
`ordinary-set-absent-chain`) already rejects it by its identity mark and falls back to the kernel.

- **Catalog** (`native-realm-catalog.ts`): `GENERATOR_FUNCTION_PROTOTYPE_ID` is exported and appended to
  `NATIVE_INTRINSIC_SELECTORS` (no earlier selector moves). The row is #8121's (`prototype`, @@toStringTag
  `"GeneratorFunction"`, `constructor` an initial key only).
- **Held-ness** (`native-realm-requirements.ts`): GFP joins the generator family's ids (`GENERATOR_IDS`), so a program
  that owns a generator holds it; %GeneratorPrototype%'s `constructor` becomes a held reference.
- **Allocation** (`realm-family-bodies.ts`): `entryLinkedObjects` names each held object whose catalog [[Prototype]] is a
  realm entry; `realmFamilyAllocation` creates it with a null link and clears the known-null mark (`clearObjectFlag`,
  beside `markObjectFlag`). `familyObjects`' `kernelId` names Function.prototype by its entry's id (`function-prototype`),
  as the entries do.
- **Kernel** (`builtin-function-prototype-bodies.ts`, `builtin-function-bodies.ts`):
  - `parentLink` answers the entry for an entry-linked object while its link is still the unresolved null
    (`entryLink`, a `ref.eq` per linked object; a link a later slice's SetPrototypeOf resolves is read as is), so the
    lookup, `ordinaryParent`,
    `buildBuiltinFunctionParentStep` (and through it `js.object.get-prototype-of`, `js.object.unheld`, the for-in walk)
    follow GFP → Function.prototype.
  - `sourceClosurePrototype` (one helper, replacing `abortIfGeneratorFunction`): a source closure's [[Prototype]] is GFP
    where its bag carries the generator-function brand (`isGeneratorFunction`), else Function.prototype; the metadata
    slot answers it, and the lookup probes GFP's storage in place for a generator function (its hidden `constructor`
    still aborts in `findOwn`), then Function.prototype's bag, without re-entering the walk. The operand `generatorFunctions?: true`
    becomes `generatorFunctionPrototype?: number`, GFP's global.
  - `js.object.inherits` (`source-object-bodies.ts`): where the realm holds an entry-linked object, an `$Object`
    cursor's link is still read directly (only `entryLink` substituted, so an identity-only object such as the global
    object never aborts there), and a function cursor's is the kernel's [[GetPrototypeOf]]; otherwise the body is as
    before.
- **IR** (`dynamic-function-operations.ts`, `dynamic-object-tag.ts`): `functionChainAnswer` answers a walk for GFP by
  the function's [[GetPrototypeOf]] (`isPrototypeOf`, `instanceof`); a function's tag is `[object GeneratorFunction]`
  where its [[Prototype]] is GFP (the run-time abort where the program names `Symbol`, which could redefine the tag);
  GFP itself and its heirs are tagged by GFP's own @@toStringTag (`ITERATOR_TAGS`, inherited, so an heir in a program
  that names `Symbol` takes `unlessTagged`'s abort).
- **Removed duplicates / dead guards:** `GENERATOR_PROTOTYPE_UNHELD_KEYS` and its own-property guard row (every key of
  %GeneratorPrototype% is now held), the generator-function @@toStringTag owner in `unheldSymbolKeyOwners`
  (GFP's tag is seeded), and `abortIfGeneratorFunction`.
- **Not in this slice:** %GeneratorFunction% itself. With it, GFP becomes a complete row, so a for-in over a generator
  function (`verifyProperty`'s `isEnumerable`, `length-dflt.js` …) and the `GeneratorFunction/*` tests can run.
  Next slice (the review's recommendation): hold %GeneratorFunction% as an abort-callable constructor entry (calling
  it needs the dynamic-function compiler) whose [[Prototype]] is %Function%, and hold %Function% only where the
  function family is already held.
- **Follow-up:** a bound function's [[Prototype]] is always Function.prototype, so a bound generator function answers
  it (and its tag) wrongly; already wrong on main before this slice:
  [#8133](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8133-ir-bound-function-prototype-of-target).
- **Acceptance.** Correctness: `tests/issue-8130-ir-generator-function-prototype.test.ts` (Node agreement for the
  [[Prototype]] of declarations, expressions, object and class methods; GFP's descriptors and tag; reads through GFP to
  Function.prototype and Object.prototype, `call`/`bind`; `instanceof`, `isPrototypeOf`, `Object.prototype.toString`;
  the tags of GFP and its heirs, with and without `Symbol`; `instanceof`/`isPrototypeOf` on the global object in a
  generator program; an heir's write of Function.prototype's read-only `name`; aborts for `g.constructor`, GFP's own `constructor` and a
  for-in over a generator function); family subset with no pass → not-pass; the full ES5 guard with no
  pass → not-pass. Code quality: no new module; the entry link is one table (`entryLinkedObjects`) read by the
  allocation, the kernel's parent step and `inherits`; one helper for a source closure's [[Prototype]].

## Result

Census (`prepared-census.mts --harness real`), base = clean worktree of main `da995e6f7` (`/home/user/wt-base`) vs
this branch, 2026-12-18.

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family (298 files above, `.tmp/fam.txt`, `--jobs 1`, final code) | 87 | 109 | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200, `--jobs 1`, final code; base `/home/user/lanes/w11/s5-base.jsonl`) | 987 | 989 | 0 |

ES5 output is byte-identical: `scripts/prepared-byte-identity.mts` gives the same 805 lines on base and on the final
code; only generator programs change (+~1.2 KB: GFP, its link and the kernel's generator branches).

Speed (`.tmp/perf.mts`, best of 9 instantiations, final code vs base `da995e6f7` vs the first review round, 2026-12-18):

| program | base | first round | final |
|---|---|---|---|
| 500,000 × (`g.call`, `g.hasOwnProperty`) on a generator function | 47 ms | 139 ms | 69 ms |
| the same reads on a plain function, generator in the program | 36 ms | 29 ms | 31 ms |
| 20,000 generator objects, two `next()` each | 8–9 ms | 12 ms | 10 ms |
| ES5-shaped loop (no generator; identical binary) | 23 ms | 22 ms | 23 ms |

An inherited read of a generator function probes GFP's storage in place before Function.prototype's; GFP is
identity-only (its `constructor` is not held), so a miss there takes the checked `findOwn` path. That cost goes with
%GeneratorFunction% (next slice), which makes GFP a complete row.

New passes in the family: `GeneratorPrototype/{next,return,throw}/{length,name,property-descriptor,this-val-not-*}`,
`GeneratorPrototype/constructor.js`, `GeneratorFunction/prototype/not-callable.js`, and
`{statements,expressions}/generators/{default-proto,prototype-relation-to-function}.js`. The first blocker of the
family's remaining former `getPrototypeOf` rows is now GFP's unheld `constructor` (`unmodelled:%GeneratorFunction.prototype%`):

| n | where |
|---|---|
| 18 | `GeneratorFunction/*`: `Object.getPrototypeOf(function*(){}).constructor`, %GeneratorFunction% |
| 7 | `{statements,expressions}/generators/{length-dflt,length-property-descriptor,prototype-property-descriptor,name}.js`: `verifyProperty`'s for-in over a generator function walks GFP, whose own keys are not all held |

Both need %GeneratorFunction% (next slice, above). Tests: `tests/issue-8130-ir-generator-function-prototype.test.ts`;
`tests/issue-8038-*` and `tests/issue-8121-*` drop their pinned aborts that now agree with Node (`Object.getPrototypeOf(g)`,
the tag of a generator function, %GeneratorPrototype%'s `constructor`).

## Adversarial review

Fresh-context review, verdict **FIX-FIRST**; every finding fixed on the branch:

| finding | resolution |
|---|---|
| BLOCKER: `Object.prototype.toString` of GFP and of `Object.create(GFP)` answered `[object Object]` | GFP's own @@toStringTag joins `ITERATOR_TAGS` (`inherited`, so an heir in a `Symbol` program takes `unlessTagged`'s abort); pinned |
| MAJOR: in a generator program `glob instanceof Object/F`, `F.prototype.isPrototypeOf(glob)` aborted (the heterogeneous `inherits` walked every link through `parentLink`'s unmodelled abort) | `inherits` reads an `$Object` cursor's link directly with only `entryLink` substituted; the kernel's [[GetPrototypeOf]] only for a function cursor; pinned |
| minor: `entryLink` answered Function.prototype by GFP's identity, ignoring the link | answers the entry only while the link is the unresolved null (`unresolvedLink`: null, known-null mark clear) |
| perf: inherited reads on generator functions ~2× slower | `ref.eq` instead of `sameValue` in `entryLink`; the lookup probes GFP's storage in place and goes straight to Function.prototype's bag (table above) |
| follow-up: a bound generator function's [[Prototype]] (wrong on main too) | [#8133](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8133-ir-bound-function-prototype-of-target) |
| `markObjectFlag(…, clear = true)` boolean parameter | `clearObjectFlag`, both over one private `updateObjectFlags` |
| `kernelId` nested ternary | a `KERNEL_IDS` map |
| bare `findIndex(…)!` in `native-builtin-functions.ts` | `generatorFunctionPrototypeIndex`, which fails with a message |

