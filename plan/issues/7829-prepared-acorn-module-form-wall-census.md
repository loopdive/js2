---
id: 7829
title: "M2 wall census: acorn's module form on the Prepared path (standalone)"
status: done
created: 2026-12-05
updated: 2026-12-06
completed: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7714, 7696, 7719]
---

# M2 wall census: acorn's module form on the Prepared path (standalone)

Plan-only issue: this measures milestone M2 of #7684 (acorn's dist module plus the generated driver) and names
its walls. It contains no code.

## Measurement

**Tree.** An integration tree, local and not pushed, at head `69e3737e`:

- main `07653251`;
- #7777 `673c74f2`;
- #7772 `699c384f`;
- #7885 `b9e53655`.

The only merge conflicts were the expectation rows in `tests/issue-7354-o2-object-values.test.ts`. Measured
2026-12-05.

**Command.** `pnpm dogfood:acorn-prepared --self-parse --form module --json`. Acorn is 8.16.0: 7,591 lines with the
driver, which makes 865 checks.

### Wall 1: export presentation

This is the only program-level refusal. After 168 s the compile refuses with `presentation-unsupported`. The
dogfood script reports only that code. A probe (`requiredPreparedFailure(result).gaps`) lists 22 gaps, one per
name in acorn's single `export { … }` declaration:

| Gap code | Count | Bindings |
|---|---|---|
| `global-export-join` | 15 | `Node`, `Parser`, `Position`, `SourceLocation`, `TokContext`, `Token`, `TokenType`, `defaultOptions`, `keywordTypes`, `lineBreak`, `lineBreakG`, `nonASCIIwhitespace`, `tokContexts`, `tokTypes`, `version` |
| `export-binding-join` | 7 | `getLineInfo`, `isIdentifierChar`, `isIdentifierStart`, `isNewLine`, `parse`, `parseExpressionAt`, `tokenizer` |

The source is `src/compiler/ir-program-presentation.ts`, in the exports join (~:520-600). That join accepts only
two kinds of export:

- a **numeric** global whose source binding, ABI slot and physical export join exactly;
- a **function** whose declaration has `primitive` slots and whose signature is numeric.

Acorn exports something else:

- classes and constructor functions (`Parser`, `Node`, …);
- objects (`defaultOptions`, `tokTypes`, …);
- RegExps (`lineBreak`, `lineBreakG`, `nonASCIIwhitespace`);
- a string (`version`);
- functions that take and return dynamic values (`parse`, `tokenizer`, …).

None of these has a standalone ABI today.

### Behind wall 1: no further walls

A probe removes the one `export { … }` declaration from a copy of acorn. This is a measuring device only: the
result is not acorn's module. With that copy:

- the compile succeeds in 121 s, producing a 3,674,941-byte binary with 0 imports;
- there are **0 abort bodies**;
- the run **completes**: all 865 checks pass, including acorn parsing its own dist file as a module.

So M2 differs from M1 (script form, done) only in the export presentation.

**Abort sites.** Guarded run-time aborts that this run does not take: 5,587 sites in 72 families. Not walls, for
reference. The largest families:

| Family | Sites |
|---|---|
| member write of a number, boolean, bigint or string whose prototype chain holds the key | 1,049, 1,049, 1,049, 1,048 |
| a sloppy-mode `this` that is not an object | 286 |
| member read with a computed key of a string | 168 |
| `Array.prototype.push` receiver needs an unheld primitive wrapper | 90 |
| a computed string key the receiver's chain lacks | 80 |

## test262 yield (measured 2026-12-05, main `07653251`)

**Run.** `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir pnpm run test:262` over the 832 module-form tests
(`flags: [module]`, fixtures excluded).

- 830 verdicts. The run's completeness validator flagged it INCOMPLETE: `test/staging/explicit-resource-management/await-using-in-top-level-module.js`
  and `test/staging/top-level-await/tla-hang-entry.js` have no row.
- Verdicts: 220 pass, 96 skip, 493 compile_error, 21 fail.

**Classification.** Each failure's error parts were matched against the `gap(…)` details in
`src/compiler/ir-program-presentation.ts`, leaving out the transport and verdict-owner suffixes.

| Refused only on … | Tests | Examples |
|---|---|---|
| `non-numeric-boundary`: an exported function or `var` with a non-numeric slot | 66 | `module-code/verify-dfs.js`, `module-code/export-default-asyncgenerator-declaration-binding.js`, `module-code/top-level-await/fulfillment-order.js` |
| `global-export-join`: `export { name }` of a non-numeric binding | 2 | `module-code/instn-named-bndng-trlng-comma.js`, `module-code/instn-named-bndng-var.js` |
| several async-frame and mixed-projection gaps together | 2 | `expressions/dynamic-import/catch/nested-async-function-*-eval-script-code-target.js` (not an export wall) |

**Export walls: 68 tests are refused on export gaps alone.** This is an upper bound on the gain: what stands
behind the wall in each test is not measured. Another 2 tests have an export gap together with other walls.

`non-numeric-boundary` is the same family as acorn's two codes, caught earlier. The declaration capture
(`ir-program-presentation.ts` ~:341-390) refuses an exported declaration that is not numeric. Acorn exports through
one `export { … }` list of plain declarations, so it reaches the later export join instead.

**Real yield behind the export wall: 0 of 68 (measured 2026-12-05, main `07653251`).** The measurement was a local
hack, never committed. Under an environment flag it dropped the three export gap codes and treated an exported
non-primitive synchronous function like an unexported one (`slots: "none"`). The 68 tests were then re-run: 0 pass,
65 compile_error, 3 fail. The next walls are module-binding storage, not presentation:

| Next refusal | Tests |
|---|---|
| `module binding <x> has no exact typed storage` (`not-direct` 19, `unsupported` 11) | 30 |
| whole-program binding pattern requires the existing destructuring producer | 9 |
| terminal unit has no unique exact source/declaration capture | 4 |
| `await` outside an async function (`<module-init>`) | 4 |
| immutable module binding write abort, `ns` not in scope, `Function(…)`, others | 21 |

So this issue unblocks acorn's module form (M2), whose only wall it is, but no test262 test by itself. Exported
non-numeric module bindings with exact typed storage are the next wall for those tests.

**WIT.** No WIT or component decision is needed for standalone. WIT export mapping runs only when `options.wit`
is set (`witExports`, ~:855), and an unmapped export there remains its own gap (`unmapped-wit-export`).

## Implementation Plan

**Target structure.** The change sits in the presentation layer that owns both refusals,
`src/compiler/ir-program-presentation.ts`:

- the declaration capture (~:341-390);
- the exports join (~:520-600).

The capture decides each export's presentation once, and the join checks it with the same exactness as today's
numeric rows. No new path is added to the legacy compiler. No JS-host output changes, because the gc target never
reaches this presentation.

1. **One slot vocabulary.** `PresentationSlot` gains one value, `"value"`, beside `"number"` and `"boolean"`. It
   means the export's storage or parameter is the Prepared program's dynamic-value carrier. `classify` keeps its
   numeric answers. Every other source type becomes `"value"`, but only for a `--target standalone` program
   without `--wit`. A program with `--wit` keeps today's gaps until WIT maps carriers.
2. **Exported globals.** An exported non-numeric `var`, or an `export { name }` of one, is presented as a global
   of the carrier type. The join's global row then checks `type.kind === "ref"` against the carrier, in place of
   `numeric(type.val)`. The witness, the slot and the physical export must still join exactly. One row is
   parameterised by slot kind; there is no second join.
3. **Exported functions.** An exported function with a `"value"` parameter or result is presented through its
   function value, which the IR already lowers for unexported functions (`slots: "none"`). That function value
   is the carrier the program holds for the function. The export becomes a global of the carrier type that holds
   it, joined like any carrier global. It does not get a second wasm signature. This removes the "numeric or
   Boolean function declarations" refusal for standalone. Numeric-signature exports keep their direct function
   export, so their bytes are unchanged.
4. **Classes.** `export class` and `export { Parser }` (a class binding) are carrier globals as in step 2.
   Today's separate class refusals ("evaluates its extends clause") are other walls and stay as they are.
5. **Type queries.** The capture keeps its checker queries but routes them through `ctx.oracle`, if the
   presentation has one. Otherwise it keeps the existing raw calls, with no growth (oracle ratchet). The #7824
   crash site (~:350) is one of them. #7824 is not fixed here.

**Decision needed before code: the carrier export type.**

- (a) Export the concrete carrier reference type. Exact, but it makes the runtime's rec group part of the module's
  public interface.
- (b) Export it as `anyref`, which the program refines on its own side. Opaque to the embedder, and it keeps the
  rec group private.

Recommendation: (b). A standalone embedder can only hold and pass these values anyway.

**Code-quality acceptance.**

- Step 1 adds exactly one slot kind, and the global row and the declaration capture are parameterised on it. No
  copied join and no per-binding branches.
- `ir-program-presentation.ts` does not grow past its LOC budget. If it would, split the capture and the join into
  sibling modules first, as a separate commit with no behaviour change.

### Refined plan (as built, 2026-12-05)

Analysis on main `c35939c1` showed the emitter already exports what the presentation refuses. A non-numeric
top-level binding's storage is the standalone dynamic-value carrier, a `(mut externref)` global, and the physical
plan (`src/ir/program-physical-plan.ts`, exports loop) already exports a global target as that global. A function in
`export { f }` with dynamic parameters is exported as its unit, a direct function `(externref …) -> externref`. So the
work is: present the carrier globals, and route a dynamic function's export to the function value the IR already
makes for functions read as values (`src/ir/function-declaration-values.ts`, #7354 F1b). No new ABI layer, no new
boxing path, no emitter change.

1. **Producer (`src/ir/function-declaration-values.ts`).** One predicate, `exportsAsValue(fn)`: a function value
   with a parameter (every function value's parameters are dynamic, `functionDeclarationUnit`) is exported as its
   value. `functionDeclarationsReadAsValues` counts a name in the entry's local `export { … }` list as a value read
   when `exportsAsValue` and the existing `supportsModuleHome` contract both hold. A parameterless function keeps its
   direct export, so a numeric `main` is unchanged.
2. **Startup plan (`src/ir/module-init-plan.ts`).** `buildIrModuleInitPlan` computes the homes' bindings once and
   points an exported function value's local export at its home instead of its unit.
3. **ABI (`src/ir/program-abi-contracts.ts`).** The entry's startup plan resolves its local exports first; an
   `export-alias` callable record adds only what that plan cannot name (a re-export). Before this change both named
   the same callable for every local function, so no other program changes.
4. **Presentation (`src/compiler/ir-program-presentation.ts`).** `GlobalSlot = "number" | "value"`. The capture
   gives each top-level `var`/`let`/`const` a slot (`"number"`, else `"value"` on the native lane without `--wit`)
   and each top-level function declaration a `"value"` witness for its home. The one global join row checks
   witness slot, ABI type and physical global through the existing `physicalSlotMatches`, which treats `"value"` as
   the exact `externref` carrier, the same check as the `"promise"` slot. No second join, no per-binding branch. An
   `export var` of a non-numeric value is no longer refused at the capture on that lane.

**Deviation from the lead decision "carrier export type `anyref`".** The standalone carrier is the raw `externref`
(`src/ir/source-dynamic-contracts.ts`, #7354 T), and the exported global is the binding's own storage, which keeps
live-binding semantics (a later write is visible through the export). `externref` is opaque and keeps the runtime
rec group private, which was the reason for (b). An `anyref` export would need either a second, unsynchronised global
(breaks live bindings) or a carrier type change across the dynamic lane. So the export type is `externref`.
Approved by the project lead, 2026-12-05.

**Review round 1 (2026-12-06).** One policy, asked once: `exportCarrierProjection(policy, wit)`
(`src/ir/source-dynamic-contracts.ts`) is `"standalone-native"` on the native lane without `--wit`. `src/compiler.ts`
puts it on the preparation input. The producer (`exportsAsValue(fn, projection)` in the entry's export reads and in
`buildIrModuleInitPlan`) and the presentation's capture read that same field, and the capture refuses a field the
options do not ask for (`option-association`). A `--wit` program therefore gets no home for an exported function,
and its refusals are those of main (only the renamed gap text differs). Also: one `externSlot` predicate for the
Promise and carrier slots; the capture refusal text now reads "top-level global storage needs a number or, on the
carrier-export projection, a non-Boolean slot"; the test proves live storage (`r = null; o = P; s = list; wrap = sum`
after the module's checks show through the exports) and that `--wit` refuses `export { f }` with main's gap.

**Unchanged (deferred).** `--wit` programs keep their refusal. `export function f(x)` (the `export` modifier) stays
on the host contract lane and refuses as before; `export class C` / `export { C }` of a `class` refuses at select
(`export-target-unsupported`), a separate wall. A parameterless function with a dynamic result is still refused at
the export join.

**Measurement first (first commit of the work).** Remove the export gaps behind a local flag, then re-run the 68
tests to measure the real gain behind the wall before committing to step 3's shape.

## Acceptance

- `pnpm dogfood:acorn-prepared --self-parse --form module` compiles with 0 abort bodies, and its run completes
  with 865 checks.
- The 68 export-only tests above are re-measured. No module test262 verdict regresses. Prepared bytes are unchanged for programs without non-numeric exports.
  gc output is byte-identical.

## Result

Measured 2026-12-05 on implementation commit `4cb1ba50` (base main `c35939c1`).

**Acorn, module form (the acceptance).** Main `c35939c1` alone still lacks two walls that open PRs remove: #7772
(`BigInt` in scope) and #7885 (String split with a RegExp). So the acceptance was measured on a local tree, not
pushed: `4cb1ba50` merged with #7772 `32978e05` and #7885 `57ac3d3a` (no conflicts).

| Run | Compiled | Abort bodies | Run |
|---|---|---|---|
| module form, integration tree | yes, 160.6 s, 5,143,065 bytes, 0 imports | **0** | **completed** (865 checks) |
| script form, integration tree | yes, 108.9 s, 3,674,526 bytes | 0 | completed |
| module form, `4cb1ba50` alone | yes, 118.3 s, 4,511,812 bytes | 2 (#7772, #7885 walls) | aborts in the split body |
| script form, `4cb1ba50` alone | yes, 90.2 s | the same 2 | aborts in the same body |

Before this change the module form refused with 22 export gaps. All 22 exports are now globals (`(mut externref)`),
and the 7 exported functions are their function values.

**test262, the 68 export-wall module tests** (`TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir`): 0 pass,
67 compile_error, 1 fail. Before: 0 pass, all refused at the export join or capture. The new first refusals are the
walls this issue predicted:

| First refusal | Tests |
|---|---|
| `module binding <x> has no exact typed storage` (`not-direct` 18, `unsupported` 9) | 27 |
| `complete synchronous numeric or Boolean function declarations are required` (`export function` modifier, deferred) | 18 |
| whole-program binding pattern requires the existing destructuring producer | 9 |
| `await` outside an async function (`<module-init>`) | 4 |
| `top-level global storage needs a numeric source classification` (`using` fixtures) | 3 |
| global export join (`instn-named-bndng-var`, `instn-named-bndng-trlng-comma`: a self-import) | 2 |
| `ns` not in scope, `Symbol` call, exported `class` | 4 |
| fail: `instn-named-bndng-dflt-named.js` (run-time abort, `x` not in scope in a closure) | 1 |

**Bytes.**

- gc: `scripts/byte-diff-corpus.mts --corpus sample`, base `c35939c1` against head: IDENTICAL (2,226 binaries,
  0 rows differ).
- Prepared (`check:prepared-bytes`, base against head): 3 rows differ. Row 54, `export var x; x = 1;` (standalone),
  was refused at the capture and now compiles: `x` is checker-`any`, so it is a carrier global. Rows 268 and 269 only
  change the refusal text, after the gap detail was renamed to `source binding slot, global ABI slot and physical
  export must join exactly`. All other rows are unchanged.

**Gates.** All pass: `check-loc-budget` (also against `origin/main`), `check-func-budget`, `check-coercion-sites`,
`check:oracle-ratchet`, `check:dead-exports`, `check:import-cycles`, `check-compiler-boundaries --mode inventory`,
`typecheck`, `check:ir-fallbacks`.

**Tests.** `tests/issue-7829-prepared-carrier-exports.test.ts` passes (2 tests). `tests/issue-7685-…` (19) and
`tests/issue-7354-vg-…` (44) pass with the updated expectations. `tests/issue-3525-prepared-pipeline-…`
(boolean/presentation) have 11 failures that also fail on base `c35939c1`, so they are not caused by this change.

### Acceptance run (2026-12-06, head `1bcc24f8` = this branch merged with main `99a3bdbf`)

- `pnpm dogfood:acorn-prepared --self-parse --form module --json`: compiled in 218.6 s, 5,143,065 bytes, 0 imports,
  **0 abort bodies, run completed** (865 checks). M2 holds on main with nothing else stacked.
- Script form (`--self-parse`): compiled in 151 s, 3,674,526 bytes, 0 abort bodies, run completed (865 checks).
- gc sample byte-diff against main `99a3bdbf`: IDENTICAL, 2,226 binaries, 0 rows differ.
- CI on `1bcc24f8`: 10 success, 34 skipped, 0 failed.
