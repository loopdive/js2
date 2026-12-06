---
id: 7831
title: "Module-binding storage wall: object-valued top-level let/const get no typed storage on the Prepared path"
status: done
completed: 2026-12-06
created: 2026-12-05
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
horizon: m
sprint: current
goal: ir-full-coverage
task_type: feature
area: ir
parent: 7354
related: [7829, 7685, 5289, 7354]
---

# Module-binding storage wall: object-valued top-level `let`/`const` get no typed storage

It measures the wall, names its causes and orders the slices; slice 1 (the lexical home) is built below.

## The wall

`prepareSourceGlobals` (`src/ir/program-source.ts` ~:1474) asks the module-binding resolver for each top-level
binding's storage (`inspectDirectBinding`, `src/ir/module-bindings.ts`). When the answer is not `supported`, the
whole program refuses: `module binding <x> has no exact typed storage: <kind>`.

## Measurement

**Whole corpus (CI).** The daily IR-path measurement (`test262-sharded.yml`, artifacts
`test262-measurement-ir-standalone-shard-*`, run 47470346382, 2026-12-05 02:55Z, main `44db78b5`, 48,735 rows):
**5,363 tests (11 % of the corpus) stop at this wall.** That is the largest single refusal on the IR path; #7829's
30 module-form tests are a small part of it.

| Kind | Tests |
|---|---|
| `unsupported` | 5,257 |
| `not-direct` | 106 |

The binding is declared in a harness file for 2,369 tests (`temporalHelpers.js` `ASCII_IDENTIFIER` 1,479,
`regExpUtils.js` `testExtendedCharacterClass` 586, `resizableArrayBufferUtils.js` `builtinCtors` 185, …) and in the
test body for 2,994. Largest areas: `built-ins/Temporal` 2,828, `built-ins/RegExp` 608, `language/expressions` 460.

**Refusal arm (main `c94975ba`, 2026-12-05).** One representative test per distinct binding (302 bindings), run with
`TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir` and a local, uncommitted probe that adds the refusal arm and the
declaration to the message. Tests are weighted by the CI count of their binding:

| Arm | Bindings | Tests |
|---|---|---|
| `no-value-kind` | 283 | 5,239 (97.7 %) |
| `not-direct` | 10 | 106 |
| `heterogeneous-assignment-retype` | 5 | 9 |
| no longer this wall on `c94975ba` | 4 | 9 |

Every `no-value-kind` binding is a top-level `let` or `const` holding an object value, by initializer:

| Initializer | Tests |
|---|---|
| RegExp literal | 1,492 |
| array literal | 1,300 |
| object literal | 466 |
| `new …` | 465 |
| function, arrow or class expression | 443 |
| call | 329 |
| property access, identifier, other | ~744 |

`not-direct`: a top-level `var` the resolver gives no home. 65 tests are harness `var`s of a multi-source program
(`print` 60, in `language/module-code`; `fnGlobalObject.js` `__globalObject` 5), where `irOwnedScriptVarHome` gives
no home because the declaring file is not the only startup source. The other 41 are test-body `var`s (module-code
`binding` 20, `x` 12, redeclared `undefined`/`NaN`/`Infinity` 6, …).

## Root cause

The resolver's value kinds mirror the slots the **legacy** compiler allocates: scalars, strings, `any`/`unknown`
(dynamic, #5289), host externs, the native Map, and `var` homes. A `let`/`const` whose checker type is an object
(RegExp, array, object, function, class instance) has none of these, so `inspectDirectBinding` returns
`no-value-kind` (`module-bindings.ts` ~:2495).

On the Prepared path that mirroring is not needed. The IR allocates the global itself (`prepareSourceGlobals`,
`type: storageType(global)`), as #7354 V already does for every top-level `var` (`irOwnedScriptVarHome`,
`src/ir/module-binding-script-var-home.ts`): with the dynamic carrier, a `var` that is not typed gets the `dynamic`
home. `let`/`const` never got the same treatment.

## Yield (measured, main `c94975ba`, 2026-12-05)

The 5,363 tests were run twice on the same head (`TEST262_PATH_FILTER_FILE`, standalone, IR path): once as is, once
with a local, uncommitted hack that gives a `let`/`const` with no value kind the dynamic carrier, as the `any`/
`unknown` arm does.

| | Base | Hack |
|---|---|---|
| stop at this wall | 5,355 | 141 |
| pass | 0 | **14** |
| fail (run) | 0 | 173 |
| compile_error | 5,363 | 5,176 |

No regressions (no `pass` → not `pass`). The hack is a measuring device, not the design; the 173 runtime failures are
to be classified in slice 1, not assumed to be correct-but-incomplete.

**What stands behind it.** The first refusal of the tests the hack lets through, by mechanism:

| Next wall | Tests | Mechanism (owner) |
|---|---|---|
| built-in global as a value in `<module-init>` (`Temporal` 1,037, `Uint8Array` 153, `globalThis` 148, `setTimeout` 106, `Symbol` 98, …) | 1,622 | built-in globals as values (#7354 milestone list) |
| `formatPropertyName` (temporalHelpers.js): rest/default/optional parameter | 1,462 | closure parameters |
| `Cannot access <x> before initialization` (compile-time TDZ proof) | 505 | lexical TDZ over module-init |
| `matchSymbols` (regExpUtils.js): dynamic initializer, string global | 453 | slice 2 below |
| class expression / unknown class in `<module-init>` | 450 | classes as values |
| closure annotations, nested closure scope | 417 | function values and closures |
| other, ≤ 121 each | ~1,267 | |

So the storage wall is the first of several walls for most of these tests. Removing it alone yields 14 passes; its
value is that it exposes the next walls in one measurement, and that the two largest (built-in globals and closure
parameters) are already milestone mechanisms.

## Implementation plan

Target structure, under the IR quality rule:

- **One IR-owned binding home, not a second one for `let`/`const`.** Generalise `irOwnedScriptVarHome`
  (`module-binding-script-var-home.ts`) to the IR-owned home of any top-level binding of a pipeline that allocates
  its own globals, in the same `IrScriptVarHome` vocabulary the resolver already reads. Rename it for what it covers
  and keep the file. No second classifier and no Prepared-only branch in `inspectDirectBinding`: the resolver
  consults the home for a lexical binding where it already consults it for a `var`.
- **Reuse the existing lexical dynamic carrier.** The `any`/`unknown` arm (#5289) already stores a `let`/`const` in
  the dynamic carrier, with its TDZ global. An object-valued lexical binding whose home is `dynamic` takes that same
  path: no new value kind, no new storage type.
- **The ordinary pipeline does not change.** It keeps codegen's `scriptVarHome` (legacy's allocated slots), so gc
  output stays byte-identical. Acceptance: `check:prepared-bytes` and the gc byte-diff identical except where a test
  newly compiles.
- **Code quality acceptance.** One home function for both declaration kinds; the `no-value-kind` arm stays the
  refusal for the ordinary pipeline only by input (no home), not by a flag; no duplicated predicate between the var
  and lexical homes.

Slices, in order of measured yield:

1. **Lexical home** (5,239 tests past this wall; 14 pass directly). The generalisation above. Classify the 173
   runtime failures of the measurement; any wrong answer blocks the slice. Measure with the same filter file
   before and after.
2. **String-typed global with a dynamic initializer** (`matchSymbols`, 453 behind the wall): the lexical string arm
   (#3523 R4-M1) claims a binding whose initializer is dynamic. Decide its home by the initializer, in the same home
   function.
3. **Multi-source `var` homes** (`not-direct`, 106): a harness `var` in a program with several startup sources. This
   belongs to the harness-prelude milestone (#7354); record the measurement there instead of a slice here if that
   milestone takes it.
4. **`heterogeneous-assignment-retype`** (9): a `let` initialised with a string and later reassigned. Small; take it
   after 1–3, or fold it into the home function's write classification.

The walls behind slice 1 (built-in globals as values, closure parameters, TDZ over module-init, classes as values)
are milestone mechanisms with their own issues; this issue reports their measured share and does not plan them.

Measurement artifacts (not committed): the representative list, both result files and the classification are in
the T-main-red session scratchpad; the commands above reproduce them.

## Slice 1 (as built)

- `src/ir/module-binding-script-var-home.ts`: `irOwnedScriptVarHome` answers `dynamic` for an owned, unannotated
  top-level `let`/`const` on the carrier lane whose checker type has no number, boolean or string part and is not
  `any`/`unknown` (`holdsUntypedValue`: an object, symbol, bigint, `null`/`undefined`, or a union of them). The
  measurement's first cut (object types only) left `temporalHelpers.js`' `SKIP_SYMBOL` (1,479 tests) walled.
- `src/ir/module-bindings.ts`: a `lexicalHome` resolver option, asked only in the #5289 `any`/`unknown` arm, after
  every typed kind, so a native-Map or capability binding keeps its storage. One question (`ownsDynamicHome`) answers
  both that arm and the write check, so a write into the owned home accepts what the home takes.
- `src/ir/source-dynamic-provenance.ts`, `src/ir/program-source.ts`: provenance's one classifier is both
  `scriptVarHome` and `lexicalHome` (`bindingHomes`, typed as those resolver options), spread into the Prepared
  resolver options (`program-source.ts` may not grow). Provenance now sees a
  read of such a binding as possibly dynamic, as it is.

**Change from the plan.** The plan had the resolver ask the existing `scriptVarHome` option for a lexical binding.
Codegen's classifier (`scriptVarHome`, `src/codegen/index.ts`) does not check for `var`: a script `const o = {}` has a
legacy externref slot, so it would answer `dynamic` and the ordinary pipeline would change. A separate option that only
the Prepared pipeline supplies keeps the ordinary pipeline unchanged by input, without touching the legacy file.


## Slice 1 results

Measured locally (`TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir`), base main `4811c330` against the slice head,
2026-12-06.

The 5,363 tests at the wall on base:

| | pass | fail | compile_error | still at this wall |
|---|---|---|---|---|
| base `4811c330` | 0 | 0 | 5,363 | 5,355 |
| slice | 13 | 176 | 5,174 | 142 |

Every one of the 176 fails is an honest stop, not a wrong answer: 153 are named aborts ("aborted in unlowerable
unit"), 18 the `__js_value_unsupported_at` trap, 5 a trap in an unmodelled built-in prototype (`%Date.prototype%`,
`%RegExp.prototype%`). No assertion failure. The remaining wall is led by `print` (63, not-direct), `arg` (26, a number
part), `binding` (20).

ES5 (the current edition, 9,029 tests): base 5,959 pass, slice 5,960; 0 pass → not-pass, 1 fail → pass
(`annexB/built-ins/RegExp/RegExp-invalid-control-escape-character-class-range.js`).

Bytes: `scripts/prepared-byte-identity.mts` 805/805 identical; gc `scripts/byte-diff-corpus.mts --corpus sample`
IDENTICAL (2,226 binaries, 0 rows differ).

Tests: `tests/issue-7831-lexical-object-home.test.ts` (10) and `tests/prepared-module-literal-storage.test.ts` (5)
pass on Node 25.9.0.

## Review

Fresh adversarial review of `d555b642`: **PASS WITH NITS**, no wrong answer found (TDZ reads at top level, from
functions, IIFEs, closures and static fields; `const` writes; mixed unions; `null`-first; bigint, symbol, enum,
`declare`, annotated, exported and restricted-name bindings all refuse or abort). Findings and their disposition:

1. Write check ignored the new home: fixed, one `ownsDynamicHome` question answers the arm and the write check.
2. `bindingHomes` record: kept (one spread keeps `program-source.ts` within its budget), now typed as the resolver's
   own `Pick` of options.
3. Stale naming and JSDoc: JSDoc and the provenance local (`bindingHome`) fixed; the exported
   `irOwnedScriptVarHome` keeps its name, since renaming it touches files open PR #7890 edits. Follow-up rename after
   that lands.
4. Lexical arm shape: kept as an early arm, with a comment saying why the `var` rules do not apply.
5. `holdsUntypedValue`: mask renamed, doc corrected (branded intersections); `any`/`unknown` stay excluded on purpose
   (documented); the raw checker is kept, as the enclosing classifier already takes it.
6. Comment narrating `reachableScriptVarHome`: removed.
7. `lexicalHome`'s return: doc says only `dynamic` is read.
8. Missing evidence: this section.

## Slice 2 classification (measured, main `ee7d6e59`, 2026-12-06)

The 318 tests slice 1 left open (142 still at the wall, 176 honest fails), rerun on main `ee7d6e59` (after #7892)
with `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir`, grouped by the first refusal or abort that stops them.
Status on that run: 142 compile_error, 176 fail.

| Tests | First stop | Kind |
|---|---|---|
| 121 | `testPropertyOfStrings` (harness `regExpUtils.js`) aborts: `for-of iterable type dynamic not supported in slice 6` | abort |
| 63 | wall: module binding `print` (harness `doneprintHandle.js`, a host global) — `not-direct` | wall |
| 26 | wall: module binding `arg` — `unsupported` (a number part) | wall |
| 18 | run-time trap `__js_value_unsupported_at` (Array, Function, Iterator, String, RegExp match-indices) | trap |
| 20 | wall: module binding `binding` — `not-direct` | wall |
| 9 | wall: module binding `x` — `not-direct` (`with` scopes) | wall |
| 7 | abort: `ClassExpression` in a module-init closure | abort |
| 5 | abort: TDZ check with no Prepared throw in a module-init closure | abort |
| 5 | wall: `__globalObject` — `not-direct` | wall |
| 5 | trap in an unmodelled built-in prototype (`%Date.prototype%` 4, `%RegExp.prototype%` 1) | trap |
| 4 each | aborts: for-of head shape; `ClassDeclaration` before tail; capability-deferred binary operator; wall: `relativeTo` | mixed |
| 23 | 18 smaller groups of 1–2 tests (walls on `NaN`, `Infinity`, `undefined`, `varTarget`, …; aborts on `ImportKeyword`, out-of-scope identifiers, …) | mixed |

### Yield of the largest group (measured)

The 121 tests (114 `built-ins/RegExp/unicodeSets`, 7 `built-ins/RegExp/property-escapes`) all stop in one harness
function. Two local probes on `ee7d6e59`, editing an uncommitted copy of `regExpUtils.js` only:

1. The two `for (let string of …Strings)` loops as index loops: all 121 move to the next abort in the same function,
   `template substitution lowered to dynamic, which has no number→string provider`.
2. Also the two failure messages as plain strings: **121 / 121 pass.**

Both loops and both messages run only when an assertion fails, so the happy path needs the two lowerings to exist,
not to be fast. The yield of slice 2 is therefore 121 tests, from two mechanisms the IR does not have on the Prepared
path: a `for-of` over a dynamic iterable (an array at run time here), and a template substitution of dynamic values.
Neither is a module-binding storage question: slice 2 leaves this issue's wall and should be filed as its own issue
under #7354.

### Corpus-wide first stops (measured, nightly run 47597937260, main `aabc9132`, 2026-12-06)

On the full corpus (48,735 rows), before #7892 unmasked the 121 RegExp tests above:

| First stop | Tests |
|---|---|
| `for-of iterable type dynamic` in `<module-init>` (compile_error) | 26 (RegExp 13, Temporal 9, statements 3, BigInt 1) |
| `template substitution lowered to dynamic` in `<module-init>` (compile_error) | 9 |
| the same in a module-init closure (abort) | 6 |

So the two mechanisms stop at least 121 + 26 + 15 = 162 tests first; tests stopped earlier by another refusal are not
counted. Slice 2 moves to its own issue, #7839.

### Left out: `print` (63)

The 63 tests at `print` call the async harness's `$DONE` (`doneprintHandle.js`), which prints through a host global.
That is a host-capability question (how a standalone program reports an async completion), not module-binding
storage; it stays out of this issue.
