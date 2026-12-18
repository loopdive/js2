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
  realm entry; `realmFamilyAllocation` creates it with a null link and clears the known-null mark (`markObjectFlag`
  gains its `clear` form). `familyObjects`' `kernelId` names Function.prototype by its entry's id (`function-prototype`),
  as the entries do.
- **Kernel** (`builtin-function-prototype-bodies.ts`, `builtin-function-bodies.ts`):
  - `parentLink` answers the entry for an entry-linked object (`entryLink`), so the lookup, `ordinaryParent`,
    `buildBuiltinFunctionParentStep` (and through it `js.object.get-prototype-of`, `js.object.unheld`, the for-in walk)
    follow GFP → Function.prototype.
  - `sourceClosurePrototype` (one helper, replacing `abortIfGeneratorFunction`): a source closure's [[Prototype]] is GFP
    where its bag carries the generator-function brand (`isGeneratorFunction`), else Function.prototype; the metadata
    slot answers it, and the lookup continues at GFP for a generator function. The operand `generatorFunctions?: true`
    becomes `generatorFunctionPrototype?: number`, GFP's global.
  - `js.object.inherits` (`source-object-bodies.ts`): where the realm holds an entry-linked object, each link is the
    kernel's heterogeneous step (an ordinary object's chain can now reach a function object); otherwise the body is as
    before.
- **IR** (`dynamic-function-operations.ts`, `dynamic-object-tag.ts`): `functionChainAnswer` answers a walk for GFP by
  the function's [[GetPrototypeOf]] (`isPrototypeOf`, `instanceof`); a function's tag is `[object GeneratorFunction]`
  where its [[Prototype]] is GFP (the run-time abort where the program names `Symbol`, which could redefine the tag).
- **Removed duplicates / dead guards:** `GENERATOR_PROTOTYPE_UNHELD_KEYS` and its own-property guard row (every key of
  %GeneratorPrototype% is now held), the generator-function @@toStringTag owner in `unheldSymbolKeyOwners`
  (GFP's tag is seeded), and `abortIfGeneratorFunction`.
- **Not in this slice:** %GeneratorFunction% itself. With it, GFP becomes a complete row, so a for-in over a generator
  function (`verifyProperty`'s `isEnumerable`, `length-dflt.js` …) and the `GeneratorFunction/*` tests can run. It
  needs a constructor row linked to %Function%, which the generator family would then hold (next slice).
- **Acceptance.** Correctness: `tests/issue-8130-ir-generator-function-prototype.test.ts` (Node agreement for the
  [[Prototype]] of declarations, expressions, object and class methods; GFP's descriptors and tag; reads through GFP to
  Function.prototype and Object.prototype, `call`/`bind`; `instanceof`, `isPrototypeOf`, `Object.prototype.toString`;
  an heir's write of Function.prototype's read-only `name`; aborts for `g.constructor`, GFP's own `constructor` and a
  for-in over a generator function); family subset with no pass → not-pass; the full ES5 guard with no
  pass → not-pass. Code quality: no new module; the entry link is one table (`entryLinkedObjects`) read by the
  allocation, the kernel's parent step and `inherits`; one helper for a source closure's [[Prototype]].

## Result

Census (`prepared-census.mts --harness real`), base = clean worktree of main `da995e6f7` (`/home/user/wt-base`) vs
this branch, 2026-12-18. Files the busy box timed out or lost a child on were re-run alone (`--jobs 1`).

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| family (298 files above, `.tmp/fam.txt`, `--jobs 2`) | 87 | 109 | 0 (2 census timeouts, both pass alone) |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200, `--jobs 1`; base `/home/user/lanes/w11/s5-base.jsonl`) | 987 | 989 | 0 (3 timeouts / child exits, all pass alone) |

ES5 output is byte-identical: 30 evenly spaced ES5 sample files (with `assert.js`, `sta.js`, `propertyHelper.js`)
compile to the same binary on base and branch; only generator programs change (+~1 KB: GFP and its link).

Speed (`.tmp/size.mts`, busy box, 2–3 runs each): a loop of 200,000 `g.call`/`g.length` reads of a generator
function takes ~125–145 ms vs ~60–100 ms on base: an inherited read of a generator function now walks GFP (an
identity-only object, so the kernel's checked path) before Function.prototype, where base skipped it. A generator
object loop and an ES5-shaped loop are unchanged within noise.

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
