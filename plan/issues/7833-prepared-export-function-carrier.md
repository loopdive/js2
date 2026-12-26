---
id: 7833
title: "Prepared standalone: non-primitive `export function` / `export default function` (generators included) as carrier exports"
status: done
completed: 2026-12-25
created: 2026-12-06
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7829, 3518]
depends_on: [7829]
import-cycles-allow:
  - ir->frontend: 13 # 2026-12-06 (#7833): the clean frontend-ts classifier src/frontend/function-export-signature.ts is read by src/ir/source-dynamic-contracts.ts (itself destined for frontend-ts) and by the checker-walking exportsAsValue in src/ir/function-declaration-values.ts (mixed-needs-split); no SCC grows.
---

# Prepared standalone: non-primitive `export function` / `export default function` as carrier exports

## Problem (measured)

#7829 presents a non-numeric export as a `(mut externref)` global that holds the binding's dynamic-value carrier.
The program must be `--target standalone` without `--wit`. It covers local `export { f }` lists and
`export var/const`. Functions declared with the **`export` modifier** are still refused at the declaration capture
(`src/compiler/ir-program-presentation.ts`, "complete synchronous numeric or Boolean function declarations are
required"). This holds for `export function f(x)`, `export function* g()`, `export default function* ()` and async
generators.

**Measured 2026-12-06 on main `aabc9132`.** This is the 68-test set of #7829: the module-form tests refused only on
export gaps. Run: `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir`.

First refusals on main (0 pass):

| First refusal | Tests |
|---|---|
| `export function` with a non-primitive signature (14 of 18 are generators) | 18 |
| typed storage for an exported module binding (another lane's issue) | 27 |
| destructuring producer | 9 |
| `await` in `<module-init>` | 4 |
| Boolean / `using` resource export | 3 |
| `export { … }` join | 2 |
| `export class` | 1 |
| others | 4 |

**Yield.** A local hack, not committed, treated the 24 rows of the four export-family refusals as follows: an
exported non-primitive function becomes an unexported function value, and the export gaps are dropped. The re-run
gave **4 pass**, 2 fail and 18 compile_error. All four passes are exported generators:

- `module-code/eval-export-gen-semi.js`
- `module-code/export-default-generator-declaration-binding.js`
- `module-code/eval-export-dflt-gen-anon-semi.js`
- `module-code/eval-export-dflt-gen-named-semi.js`

The rest stop on other walls:

- typed storage;
- Generator/AsyncGenerator result contracts;
- `Function(…)`;
- `.next` on externref;
- `export class` (3 tests: `instn-iee-bndng-cls`, `instn-star-props-nrml`, `get-nested-namespace-props-nrml`).

Parameterless functions with a dynamic result block **no** test (0), so they are out of scope.

## Implementation Plan

**Target structure.** This extends #7829's mechanism and adds no second mechanism:

- the policy is `exportCarrierProjection` (in `src/ir/source-dynamic-contracts.ts`), threaded on the preparation
  input;
- the producer is `exportsAsValue` in `src/ir/function-declaration-values.ts` and the home targeting in
  `src/ir/module-init-plan.ts`;
- the presentation keeps one global join row, with the `"value"` slot.

1. **Producer.** Today `functionDeclarationsReadAsValues` counts a function as exported-as-value only when the
   entry names it in a local `export { … }` list. Extend that one test to also accept a function declaration in
   the entry that carries the `export` modifier, including `export default function` (named or anonymous). The
   same `exportsAsValue(fn, projection)` predicate decides, so nothing is duplicated.
   - Widen `exportsAsValue` from "≥1 parameter, every parameter dynamic" to "the signature is not primitive". This
     covers generators and async generators, whose results are never primitive.
   - A function with a primitive signature keeps its direct function export, so #3518's typed programs stay
     byte-identical. Verify this on the #3518 tests and in `check:prepared-bytes`.
2. **Presentation capture.** In the declaration capture, an exported function declaration that is not primitive
   gets the same `"value"` witness the `export { f }` path gets, on the carrier-export projection only. It no
   longer takes the refusal branch.
   - The refusal stays exactly as it is for `--wit`, for non-standalone targets and off the projection.
   - The asynchronous/Promise branch is unchanged: an async function with a numeric fulfilment keeps its
     `promise` presentation.
3. **Default export.** `export default function* () {}` has no source name. Its binding is the module's `default`
   binding, so the export is the `default` global. Reuse whatever names the default binding today (the module-init
   plan's default binding). If no home exists for it, refuse at select with a precise reason. Never claim it and
   then withdraw it.
4. **Generators.** These exports are only function values (the carrier). Calling a generator, and its `.next`,
   are other walls; this issue does not touch them.

**What it reuses / removes.**

- It reuses #7829's policy, witness, join row and home targeting.
- It removes the separate refusal branch for exported non-primitive functions on the projection: one branch handles
  exported and listed functions alike.

**Code-quality acceptance.**

- One predicate (`exportsAsValue`) and one producer test decide for both export spellings. There is no
  modifier-specific copy of the list path.
- The capture's function branch is not duplicated, and its size stays within the existing budgets.

## Acceptance

- The 4 generator tests above pass on the IR path with standalone, and none of the 68 regresses.
- The #3518 numeric `export function` programs keep their direct exports. `check:prepared-bytes` changes only
  where intended, each change explained.
- gc sample byte-diff is IDENTICAL.
- Node 25 run of the changed test files, through T-main-red.
- Acorn M1 (`pnpm dogfood:acorn-prepared --self-parse`) and M2 (`… --form module`) still compile with 0 abort
  bodies and their runs complete.
- A fresh adversarial review, with the verdict recorded in the PR.

## As built

One mechanism, #7829's, now serves both export spellings:

- **Predicate.** `exportsAsValue(checker, fn, program)` (`src/ir/function-declaration-values.ts:70`) is "a
  synchronous entry declaration without a primitive signature, under the carrier-export projection". It replaces
  #7829's "≥1 parameter" test, so generators (never primitive) qualify and a typed numeric function (`add(a: number,
  b: number)`) keeps its direct export. An `async` declaration (async function or async generator) is excluded: it
  keeps the presentation's Promise branch and its refusal at the declaration capture, exactly as on main, because no
  home carries its value (the trampoline would box an AsyncGenerator or a Promise of a dynamic fulfillment, which
  fails only later, at legalization). `program` may be undefined (no projection), so the plan passes its optional
  input as is.
- **Shared classification.** `primitiveSignature` (`src/frontend/function-export-signature.ts:39`, new, a clean
  `frontend-ts` module importing only `frontend/typescript.ts`) is the presentation capture's old inline slot
  computation, moved so the capture and the predicate ask the same function. `promiseFulfillment` there also
  replaces the identical `hostPromiseFulfillment` copy in `src/ir/source-dynamic-contracts.ts` (duplicate removed).
  It joins the `frontend-ts` roots and entries in `scripts/compiler-boundaries.json`
  (`tests/issue-3518-compiler-boundaries.test.ts` pins that list, updated). The two `src/ir` readers add two
  `ir->frontend` value edges, granted in this file's frontmatter.
- **Producer.** `functionDeclarationsReadAsValues` (`function-declaration-values.ts:123`) counts an
  export-modifier declaration as exported, next to the `export { … }` names. The export arm (`:145`) no longer
  requires `supportsModuleHome` in a sole source: such an export has no other presentation, so a home its contract
  cannot have refuses by name in `functionDeclarationValues` (for example "is in a module that runs no top-level
  code") instead of at the export join. Async declarations never reach this arm (the predicate excludes them).
- **Lane.** `dynamicLane` (`source-dynamic-contracts.ts:152`) keeps an export-modifier declaration whose export is
  its value on the native lane (no host calls it). It takes a `LanePolicy` (`:100`), the source policy with the
  program's required `exportsAsValue`, built once in `programDynamicContracts` (`:496`) from the same memoized
  closure the producer uses (the lane asks it at every contract query of an exported declaration).
  `nativeDynamicLane` no longer goes through `dynamicLane`: it is the declaration-free question "wasmgc standalone".
- **Home targeting.** `buildIrModuleInitPlan` keeps `valueHomes` (`module-init-plan.ts:275`) and targets the
  export-modifier intent at the home (`:408`). Its input now carries the program (`carrierExports`,
  `program-source.ts:1603`) instead of the bare projection, since the predicate needs the entry.
- **Default export.** An anonymous `export default function` needs a binding for its home, and the module has none
  to reuse: `export default <expr>` plans `targetBindingId: null`, and the callable record's `"default"` names the
  unit, not a value home. So its home binding is the spec's `*default*` (§16.2.1.6.4; `functionBindingName`,
  `function-declaration-values.ts:87`), which no source name can collide with. It names the home binding, the
  trampoline and the presentation witness. Refusals print the function's own name instead (`functionName`, `:92`:
  `default` for the anonymous one, as SetFunctionName gives it), both in `functionDeclarationValues` and in the
  result-contract refusal (`source-dynamic-contracts.ts:621`). The export name stays `default`, joined to the home
  by the plan's own export intent (the `export-alias` row is skipped, as for #7829). No new ABI or emitter code.
- **Presentation.** The capture (`ir-program-presentation.ts:383`) records an export-modifier declaration whose
  export is its value as an internal (`slots: "none"`) declaration; its `"value"` witness (`:355`) also covers the
  anonymous default. The local that gates the non-exported case is `ordinary` (neither async nor a generator), not
  to be confused with the captured `synchronous` slot field. The refusal branch is unchanged for `--wit`, for async
  declarations and off the projection.

Not done:

- **Async exports.** `export async function` / `export async function*` with a non-primitive signature keep main's
  refusal at the declaration capture ("complete synchronous numeric or Boolean function declarations are required").
  An async function value needs an AsyncGenerator / dynamic-Promise result carrier, the result-contract wall the
  plan lists.
- **Calling generators.** An exported generator's own body is an abort body ("generator g needs host-only
  env.__gen_create_buffer"): the program makes and exports its function object but never runs the body. The test
  asserts exactly those abort bodies.

## Result

Measured 2026-12-06 on the review-fix head (main `aabc9132` + this change), against a base tree from
`git archive aabc9132`.

| Check | Result |
|---|---|
| 4 target tests (standalone, IR path) | 4 pass (all compile_error on main) |
| #7829's 68-test set | base 0 pass / 67 CE / 1 fail → head 4 pass / 63 CE / 1 fail (same fail, `instn-named-bndng-dflt-named.js`); no pass → not-pass; `export-default-asyncgenerator-declaration-binding.js` keeps main's refusal text |
| `tests/issue-3518-*` (226 files, 9,091 tests) | base 167 failed, head 160 failed before the pinned-roots update; the one pass → fail (`compiler-boundaries` frontend-ts roots pin) is updated and passes (125/125) |
| Related Prepared tests (41 files, 1,345 tests) | base 14 failed, head 14 failed, the same tests; only the renamed D1/P rows differ |
| `check:prepared-bytes` (805 rows) | every compiled row identical; 4 refusal rows change message (below) |
| gc sample byte-diff | IDENTICAL: 0 rows differ, 2,226 identical binaries |
| Acorn M1 (`--self-parse`) | compiled, 3,674,526 bytes, 0 abort bodies, 5,579 abort sites, run completed, 0 imports (same as before the review fixes) |
| Acorn M2 (`--self-parse --form module`) | compiled, 5,143,065 bytes, 0 abort bodies, 6,309 abort sites, run completed, 0 imports (same) |
| Gates (loc, func vs main, coercion, oracle, dead-exports, import-cycles with the grant, boundaries inventory, typecheck, ir-fallbacks, biome, prettier) | all pass |

`check:prepared-bytes` rows that changed, each still refused:

- 183 `function f(x) {…} export { f };`, 184 `… export { f as g };`, 185 `export default function f(x) {…}`, 245
  `export function f(v: any): any {…}`: these were refused at the export join or the declaration capture; they are
  now refused by name ("function declaration 'f' read as a value is in a module that runs no top-level code"),
  because their export is their function value and a module without top-level code has no module-init to make it.
- The matching rows of `tests/issue-7354-p-parameter-contracts.test.ts` (3) and
  `tests/issue-7354-d1-dynamic-carrier.test.ts` (1) now give their fixtures top-level code and assert the real
  outcome: the function is exported as a global (its function value); D1's numeric `main` keeps its function export
  and returns 1.

The 8 #3518 tests that fail on base and pass on head are all in
`issue-3518-promise-settlement-source-preservation.test.ts` ("executes … using exactly the recorded instantiated
bytes"). The base tree is a `git archive` without `.git`, which those tests likely depend on; they are not
attributed to this change.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `6c3d2582f1` (2026-12-08); 1 of the 2 test262 files it names pass in the standalone baseline of 2026-12-25. The rest is tracked in #4444.
