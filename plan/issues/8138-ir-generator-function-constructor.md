---
id: 8138
title: "Prepared IR path: %GeneratorFunction% as a held realm entry, the `constructor` of %GeneratorFunction.prototype%"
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
related: [8130, 8121, 8038, 8133]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-18 (#8138): +28 lines (vs main 74f2d64ee): the %GeneratorFunction% id, its row beside
  # %GeneratorFunction.prototype%'s (one `dynamicFunctionConstructor` helper now builds it and %Function%'s), that row's
  # `constructor`, the appended selector, and the `listsEveryOwnKey` mark with its accessor (adversarial review
  # finding 1). The rows belong beside their family's rows; splitting the catalog's family rows into their own modules
  # is #7976.
---

# #8138 — %GeneratorFunction% on the Prepared path

## Problem

#8130 held %GeneratorFunction.prototype% (GFP) with a partial shape: its `constructor`, %GeneratorFunction% (GF), was
not held, so `g.constructor`, `Object.getPrototypeOf(function*(){}).constructor`, a for-in or own-key query over a
generator function or GFP (`verifyProperty`'s walk) ended at the run-time abort
(`unmodelled:%GeneratorFunction.prototype%`). It also left a slowdown: an inherited read of a generator function
probes GFP first, and a miss in a partial shape takes the checked `findOwn` path.

## Measurement (base)

Subset, 323 files (`.tmp/sub.txt`): #8130's family subset (298 files: every ES2015 file under
`built-ins/{GeneratorFunction,GeneratorPrototype}`, every non-`dstr` file of `language/{statements,expressions}/generators`,
every 10th `gen-meth` and every 15th generator `dstr` file) plus the 25 other ES2015 files that read
`GeneratorFunction`, `getPrototypeOf(function*…)` or a generator function's `constructor`. Base = the clean worktree of
main `74f2d64ee` (2026-12-18), `prepared-census.mts --harness real --jobs 1`: 123 pass. First blocker this slice owns:
GFP's `constructor` (`unmodelled:%GeneratorFunction.prototype%`) in 34 files.

## Implementation Plan

Design: **GF is a callable realm entry in %Function%'s shape (identity, `length`, `name`, `prototype`), linked to the
%Function% entry, held where the realm holds both %Function% and GFP.** Entries already link to an earlier entry (a
NativeError constructor to %Error%), so GF needs no new link mechanism; holding it only beside %Function% keeps that
link resolvable and leaves every program that does not read `Function` as it was (no new held value, no ES5 change).

- **Catalog** (`native-realm-catalog.ts`): `GENERATOR_FUNCTION_ID`, a row with `prototype: "%Function%"` next to GFP's
  row, built by `dynamicFunctionConstructor`, the one helper that also builds %Function%'s row; GFP's row lists `constructor` (V8's key order: `prototype`, `constructor`) in its modelled keys.
  Where the realm does not hold GF, `heldCatalogRows` drops the property and the key stays a partial shape's hidden
  key (the abort, as before). The id is appended to `NATIVE_INTRINSIC_SELECTORS` (no earlier selector moves).
- **Held-ness**: one predicate, `holdsGeneratorFunction` (`builtin-prototype-keys.ts`): GF where the realm holds the
  Function family and the generator family. `heldFamilies` (`native-realm-requirements.ts`) asks it of the families
  the IR uses; the legalization (`functionChainAnswer`) of the program's families.
- **Kernel** (`builtin-function-property-bodies.ts`, `builtin-function-prototype-bodies.ts`): a partial shape row
  carries `whole` where its catalog row is marked `listsEveryOwnKey` (every own key, string and symbol, is listed;
  only GFP's) and no key is hidden (GFP beside GF).
  `ownKeys` skips the identity-only abort for a whole shape (its stored keys are its own keys), so for-in and own-key
  queries walk GFP; the generator branch of the lookup probes a whole GFP with `findOrdinary` directly. GFP keeps its
  identity mark: its link is still the unresolved null, which every fast path that reads `proto` must not walk.
- **IR** (`dynamic-function-operations.ts`, `functionChainAnswer`): where the program holds both the generator and
  the Function family, %Function% is on one function's chain, GF's: the walk answers it by the function's
  [[GetPrototypeOf]] (`Function.isPrototypeOf(GF)`). The GFP arm and this one share one parameterised helper
  (`parentTest`), replacing #8130's GFP-only one.
- **Refused:** calling or constructing GF (CreateDynamicFunction, dynamic code) is the dispatcher's named run-time
  abort ("call through a value of a built-in the realm cannot call"). A program that does not read `Function` keeps
  GFP partial (GF not held), so its reads of GFP's `constructor` stay the run-time abort.
- **Acceptance.** Correctness: `tests/issue-8138-ir-generator-function-constructor.test.ts` (Node agreement: GF's
  identity, own properties and attributes, [[Prototype]], tag; `instanceof`/`isPrototypeOf` over GF's chain; GFP's own
  keys and a for-in over a generator function; read-only writes, deleting GFP's `constructor`; aborts for a call and a
  construction of GF); subset with no pass → not-pass; the full ES5 guard with no pass → not-pass; ES5 programs
  byte-identical. Code quality: no new module; GF is a catalog row in %Function%'s shape; one `whole` mark read by
  `ownKeys` and the lookup; one helper for a function-chain link.

## Result

Census (`prepared-census.mts --harness real --jobs 1`), base = clean worktree of main `74f2d64ee`
(`/home/user/wt-base`) vs this branch, 2026-12-18.

| set | base pass | branch pass | pass → not-pass |
|---|---|---|---|
| subset (323 files above, `.tmp/sub.txt`; branch re-run after the review fixes, `--jobs 2`) | 123 | 145 | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`, 1,200; base: `/home/user/lanes/w12/s5-base.jsonl`, main `74f2d64ee`, complete) | 989 | 989 | 0 |

ES5 guard: the full 1,200-file run of the pre-review code differed from base in two files only
(`annexB/built-ins/Date/prototype/toGMTString/prop-desc.js`, `built-ins/Object/defineProperties/15.2.3.7-6-a-18.js`:
base abort `unmodelled:%Date.prototype%`, then pass), both through review finding 1 (%Date.prototype% walked whole).
After the fix a re-run of every ES5-sample file naming `Date` plus those two (73 files) matches base row for row (52
pass, the same aborts), so the guard on the final code is 989 → 989 with no pass → not-pass.

`scripts/prepared-byte-identity.mts`: the same 805 lines on base and on the final code (re-run after the review fixes).

New passes: `GeneratorFunction/{length,name,prototype/constructor,prototype/prop-desc}.js`,
`{statements,expressions}/generators/{length-dflt,length-property-descriptor,name,prototype-property-descriptor}.js`,
`object/method-definition/generator-prototype-prop.js`, and the `fn-name-gen` files of assignment, `let`, `var` and
for-of / assignment destructuring (`verifyProperty`'s walk over a generator function).

Remaining `unmodelled:%GeneratorFunction.prototype%` aborts (12, all `built-ins/GeneratorFunction/*`): programs that
read neither `Function` nor propertyHelper, so the realm holds no %Function% for GF to link to; most of them also call
GF. Holding GF there needs an entry whose link aborts while %Function% is unheld (next slice, if wanted).

Speed (`.tmp/perf.mts`, best of 9 instantiations, two alternating runs, base `74f2d64ee` vs branch, 2026-12-18):

| program | base | branch |
|---|---|---|
| 500,000 × (`g.call`, `g.hasOwnProperty`) on a generator function, program reads `Function` | 89–97 ms | 55–57 ms |
| the same without `Function` (identical binary) | 67–69 ms | 66–72 ms |
| the same reads on a plain function, generator in the program | 30–31 ms | 31–32 ms |
| 20,000 generator objects, two `next()` each | 9.5 ms | 10–13 ms |
| ES5-shaped loop (identical binary) | 21–31 ms | 22–28 ms |

The box was loaded (1-min load 7–9) during these runs.

## Adversarial review

Verdict: FIX-FIRST (code quality; one latent correctness finding). Resolution:

| # | finding | resolution |
|---|---|---|
| 1 | `whole` was derived for every identity-only row with `initialStringKeys` and no hidden key, so %Date.prototype% (unmodelled @@toPrimitive) could be walked whole | Live, not only latent: with a computed-key query (which holds every Date.prototype member) `Object.getOwnPropertyNames(Date.prototype)` answered wrongly instead of aborting, and two ES5 test262 files changed verdict. Completeness is now an explicit catalog mark, `listsEveryOwnKey`, set on %GeneratorFunction.prototype%'s row only; `whole` is derived from it alone (the global-object test is gone). Pins: two cases in `tests/issue-8138-…test.ts` that fail on the pre-review code. |
| 2 | GF's row duplicated %Function%'s `callable(…)` | One `dynamicFunctionConstructor(id, name, prototype)` builds both. GF is not identity-only because its row lists its own keys whole, so `verifyProperty`'s walk over it is exact; %Function% stays identity-only to keep ES5 output unchanged (comment at GF's row). |
| 3 | "GF held where Function and generators are held" was encoded twice | One predicate, `holdsGeneratorFunction` (`builtin-prototype-keys.ts`), used by `heldFamilies` (families the IR uses, via the named `FUNCTION_FAMILY` / `GENERATOR_FAMILY` entries) and `functionChainAnswer` (the program's families). |
| 4 | Wrong comment on `generatorRows` | Now: GF and its `prototype`, GFP, whose `constructor` it is. |
| 5 | `wholeShape` / `wholeObjectShape` names | `isWholeShape` (compile-time boolean), `branchIfWholeShape` (run-time instructions). |
| 6 | `parentTest` checks only the immediate [[Prototype]] | A note in `functionChainAnswer` explains why that is exact (class heritage from a generator function, GF or `Function` is refused at select; Object.setPrototypeOf of a function aborts), and pins for all four cases. |

