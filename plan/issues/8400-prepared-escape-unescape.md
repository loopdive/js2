---
id: 8400
title: "Prepared path: direct escape / unescape calls served by the realm (Annex B §B.2.1)"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir, runtime
goal: ir-full-coverage
depends_on: []
related: [7697, 3064, 7350, 7354]
# 2026-12-22: src/backend/wasmgc/resources/native-source-objects.ts +7: the two contract rows `js.object.escape` /
# `js.object.unescape` and their comment line, in the one table every realm contract row lives in (ROWS); a row cannot
# live elsewhere. The bodies are in a new runtime module; the bindings helper the rows share already existed (#7697).
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8400 — Prepared path: direct `escape` / `unescape` calls served by the realm

ES5 cluster C-escape of the test262 IR-path gate (`TEST262_COMPILER_PATH=ir`, standalone). The two ES5 files
`test/annexB/built-ins/{escape,unescape}/argument_types.js` call the Annex B globals with non-string operands
(`escape(null)`, `escape()`, `escape(-0)`, …). #7697 built the arm for `parseInt` / `parseFloat`; this issue adds the
two Annex B functions to the same arm, with the native bodies moved to the shared runtime so the realm and the legacy
standalone natives (#3064) have one implementation.

## Problem (measured 2026-12-22, main `14342e0bf5`, run `esc-before`, 122 files)

Source: `benchmarks/results/esc-before-results-esc-before.jsonl` (IR path, standalone, quickjs oracle; filter: every
file under `annexB/built-ins/escape`, `annexB/built-ins/unescape`, `built-ins/encodeURIComponent`,
`built-ins/decodeURIComponent`).

| file | result |
| --- | --- |
| `annexB/built-ins/escape/argument_types.js` (ES5) | `compile_error`: `ir/from-ast: direct call to "escape" has no exact AST-site plan in <module-init>` |
| `annexB/built-ins/unescape/argument_types.js` (ES5) | same, for `unescape` |
| the other 33 files of the two directories | 25 the same refusal (13 `escape`, 12 `unescape`), 6 `fail` (the refusal inside a closure is a run-time abort), 2 `compile_timeout` (`prop-desc.js`), `length.js` / `name.js` / `not-a-constructor.js`: `identifier "escape" is not in scope` (the value form, out of scope here) |
| the 87 URI files | 0 pass before (other refusals; neighbours only) |

Why: the Prepared lane has no plan for a direct `escape(v)` call. The ordinary pipeline's arm
(`src/ir/realm/ambient-global-function-call.ts`) admits only checker-typed string operands and names legacy's
`__escape` provider, which has no Program ABI identity on the Prepared path; so `lowerCall` falls to the
`call-graph-closure` demotion. The realm has no `js.object.escape` contract: the native bodies live only in the legacy
emitter `src/codegen/escape-native.ts` (#3064), beside `uri-encoding-native.ts`.

## Implementation Plan

The model is #7697: `parseInt` / `parseFloat` as realm-served contracts, demand-driven (a function is reserved only
for a contract some call names), with the body builders in `src/runtime/wasmgc/values/` shared by the legacy
natives. `escape` / `unescape` are the same shape with a string answer, so they join that arm instead of getting one.

| layer | module | change |
| --- | --- | --- |
| runtime body | new `src/runtime/wasmgc/values/escape-bodies.ts` | `buildEscapeDefinition` / `buildUnescapeDefinition`: the pure `escape` (§B.2.1.1) / `unescape` (§B.2.1.2) bodies, moved out of `src/codegen/escape-native.ts`. Bindings `{ nativeStrTypeIdx, nativeStrDataTypeIdx, flatString }` as `parse-number-bodies.ts`; written with the runtime idioms (`emit-idioms.ts`: `localSlotTable`, `counterLoopInstrs`, `ifEmpty`; `string-layouts.ts`: `nativeStringBoundsInstrs`) instead of private copies |
| runtime idiom | `src/runtime/wasmgc/values/emit-idioms.ts`, `string-number-grammar.ts` | `inRangeInstrs(value, lo, hi)`: the one unsigned range test (`isWsBody`'s private copy folds into it, byte-identical). `hexDigitCodeUnit(nibble, letters)`: the runtime's one hex digit emitter, the letter base (`'A'` / `'a'`) a parameter; replaces the two instruction-identical copies (`escape-native.ts`'s module-level `hexDigit`, `uri-encoding-native.ts`'s inner closure) and `json-bodies.ts`'s lowercase one. `hexDigitValue(unit, scratch)`: its decode-side counterpart (0–15, or -1), the one classifier for `unescape`, `__uri_decode` and JSON.parse's `\uXXXX` (`json-parse-string.ts`) |
| name list | new `src/shared/contracts/realm-string-functions.ts` | the four names, once: the front end's plans and the IR's name → contract table derive from it |
| inventory | `scripts/compiler-boundaries.json` | the two new modules classified (`native-runtime`, `foundation`) |
| legacy native | `src/codegen/escape-native.ts` | keeps only the registration (`__escape` / `__unescape` in `ctx.funcMap`, as `parse-number-native.ts` does for the parse bodies): one parameterised emitter for both names, the legacy flatten prelude as its `flatString` |
| contract | `src/ir/runtime/contracts/manifest.ts` | `js.object.escape`, `js.object.unescape` join `ORDINARY_OBJECT_RUNTIME_FEATURES` and the provider ids at the same index, beside `parse-float` |
| contract | `src/ir/runtime/ordinary-object-callables.ts` | two `declaration` rows `(externref) -> externref`, beside the parse rows |
| backend | `src/backend/wasmgc/resources/native-source-objects.ts` | two `ROWS` entries in the parse rows' shape; the `parseNumberBindings` helper becomes `flatStringBindings`, serving all four rows (the IR has done ToString; no ToString arm) |
| source plan | `src/frontend/builtins/prepare-number-conversion.ts` | the name list gains `escape` / `unescape`; `preparedParseCall` becomes `preparedStringFunctionCall` over the four names. Same evidence as the others: the lib declaration, the pristine global, no spread |
| flow rule | `src/ir/prepared-program/program-source-units.ts` | the renamed hook in the `converts` predicate (an argument of such a call takes no contextual type) |
| lowering | `src/ir/realm/realm-static-call.ts` | `lowerRealmParseCall` becomes `lowerRealmStringFunctionCall` over one table (name → contract, answer type); the `parseInt` radix stays its one special case. Every argument evaluated in source order, ToString of the first (absent: `"undefined"`), then the contract call, typed `string` for the Annex B pair |
| lowering | `src/ir/from-ast.ts` | the resolver member and the dispatch renamed in place: no growth |
| test | `tests/issue-8400-prepared-escape.test.ts` | `agreesWithNode` over the argument types, the unreserved set, `%XX` / `%uXXXX`, the malformed `unescape` forms, evaluation order, a program's own `escape`, the refusals by name |

Reuse: #7697's conversion-plan machinery, `lowerRealmParseCall`'s arm, `flattenStringParam`, the realm's string
layout, the runtime idioms. Duplicates removed: the second uppercase hex digit emitter and the second hex digit
classifier (`uri-encoding-native.ts` keeps neither), a fourth private range test, and the second implementation of the
Annex B algorithms that a realm-only body would have been.

Not in scope: `escape` / `unescape` as values (`length.js`, `name.js`, `prop-desc.js`; the value form is the catalog's,
as for `parseInt`); the URI functions themselves (the encoder and decoder keep their UTF-8 transcoding; only their hex
digit helpers are the shared ones); the ordinary pipeline's typed arm (`ambient-global-function-call.ts`, unchanged, as
in #7697).

### Acceptance

1. The two target files pass on the IR path; no file of the 122 measured before goes pass → not-pass.
2. `tests/issue-8400-prepared-escape.test.ts` agrees with node on: every row of the two `argument_types.js` files;
   the unreserved set; `%XX` (uppercase) below 256 and `%uXXXX` from 256, lone surrogates as code units; `unescape` of
   `%XX`, `%uXXXX`, case-insensitive hex, and the malformed forms (`%u004`, `%u004G`, `%4`, `%zz`, trailing `%`); the
   round trip; argument evaluation then ToString; a program's own `escape` kept; the spread and value forms refused by
   name.
3. Prepared standalone byte identity (`check:prepared-bytes`, the 805 proving programs, against the base checkout; no
   proving program names `escape`); the legacy tests of #3064 / #4516 / #3063 / #5123 and the standalone rows of #2500 pass. gc output cannot be
   measured: the JS host mode left main with #8057. The other bodies change: legacy `__escape` / `__unescape` by
   the shared bounds prelude's operand order and the dropped redundant `ref.cast (ref $NativeString)` after
   `__str_flatten`; `__uri_decode` and JSON.parse's `\uXXXX` loop by the shared classifier's select chain in place of
   their if-chains; `JSON.stringify`'s quote by the shared emitter's select and one scratch local less.
4. Code quality: one body module in the siblings' shape; the legacy emitter is registration only; one hex digit
   emitter and one hex digit classifier in the runtime; one range test; one lowering arm and one plan hook for the four names (no
   `if (escape)` beside `if (parse)`); the only budget grant is the two rows in `native-source-objects.ts`, dated above.

## Result (2026-12-22, branch `claude/inspiring-gates-0vbz2g-es5-escape` on main `14342e0bf5`)

Landed as planned, with two differences found by the first test run:

- **The string answer is the dynamic value, not an IR `string`.** A `js.object.*` call must carry the canonical
  declaration's result type (`native-object-access-requirements.ts` rejects any other), and the Prepared legalization
  has no arm for `dyn.string_carrier`. So `lowerRealmStringFunctionCall` types the call by the contract's declaration
  (as `realmCall` does) and boxes an externref answer to the dynamic value, the route `js.object.scan-ascii-word`
  takes; `carrierKindOf` (`dynamic-value-kinds.ts`) lists the two contracts beside it as carriers the realm answers.
  No second string recovery exists.
- `native-source-objects.ts` grows by 7 lines, not 9 (the grant note above is corrected).

Measured (`benchmarks/results/esc-{before,after}-results-esc-{before,after}.jsonl`, IR path, standalone, 122 files:
the four directories named above):

| file set | before | after |
| --- | --- | --- |
| `annexB/built-ins/escape/argument_types.js`, `unescape/argument_types.js` (ES5 targets) | 0 / 2 pass (`compile_error`) | 2 / 2 pass |
| the 35 files of `annexB/built-ins/{escape,unescape}` | 0 pass | 25 pass (19 `compile_error` → pass, 6 `fail` → pass); the 10 others unchanged: `length`, `name`, `not-a-constructor` (the value form), `prop-desc` (compile timeout), `argument_bigint` (BigInt literal) |
| the 87 URI files (neighbours) | 0 pass | 0 pass, every status unchanged |
| pass → not-pass | — | none |

- `tests/issue-8400-prepared-escape.test.ts`: 5 tests pass (argument types, the unreserved set and both hex forms,
  `unescape`'s decoding and malformed forms, evaluation order and the round trip, a program's own `escape`, the
  refusals by name).
- `tests/issue-7697-prepared-parse-number.test.ts`, `issue-7354-t-truthiness-null`, `issue-3064`, `issue-4516`,
  `issue-3063`, `issue-5123`, `issue-2868`, the two `issue-3518` contract tests: pass. `tests/issue-2500-uri-encoding.test.ts`:
  one host-mode row (`encodeURIComponent` as an env import) fails on the base checkout the same way; the standalone
  rows pass.
- `check:prepared-bytes`: all 805 proving programs identical to the base checkout (748 byte hashes, 57 refusals).
- Gates against the fork point: LOC (the one grant above, `from-ast.ts` net zero), function budget, coercion sites,
  oracle ratchet, IR layering, import cycles, dead exports: OK.
- Re-measured on the final head (`benchmarks/results/esc-after2-results-esc-after2.jsonl`, 2026-12-22, main
  `8b0dc5bab9` merged, the review fixes below included): the same 122 rows status for status (Annex B: 25 pass,
  8 `compile_error`, 2 `compile_timeout`; URI: 82 `compile_error`, 3 `fail`, 2 `compile_timeout`); pass → not-pass:
  none. Prepared standalone bytes of the 805 proving programs against main `c5609537b1`: identical (748 hashes, 29 refused, 28 threw);
  the later main commit (#8367) touches no file of this branch. Gates with `LOC_GATE_BASE=c5609537b1`: OK (net
  -240 LOC).

### Review (2026-12-22, adversarial code-quality review of the diff against this plan, fresh context)

Two findings confirmed and fixed on the branch:

- The body module added a fourth private `inRange` (beside `isWsBody`'s, `regexp-vm-arms.ts`'s signed one and the
  `string-case-body.ts` call). It is now `inRangeInstrs` in `emit-idioms.ts`; `isWsBody`'s instruction-identical copy
  folds into it (Prepared bytes unchanged), the regexp one compares signed code points and stays.
- The decode-side hex digit classifier was written twice: `unescape`'s select chain and `__uri_decode`'s `hexVal`
  if-chain, the same predicate (0–15, or -1, of a code unit through a scratch local). It is now `hexDigitValue` in
  `string-number-grammar.ts`, beside `hexDigitCodeUnit`, and both bodies call it.

Rebutted: `EscapeBindings` beside `ParseNumberBindings` (they differ in `flatString`'s contract: the parse bodies pass
a scratch `anyref` local for their ToString arm; two shared type-index fields are not an abstraction); `hexDigitValue`
beside `emitDigitValue` (a radix-36 digit classifier that leaves its local untouched for a non-digit: another
predicate); the mixed range / single-unit `UNRESERVED` table (keeps the single-member `i32.eq`, so `__escape`'s
instruction shape is the legacy one); the module-level `EXTERNREF` of `escape-native.ts` (the codegen modules'
convention; no shared constant exists). Verdict after the two folds: the quality goal is met.

### Second review (2026-12-22, fresh context, head `43205fad8a`): five minors, all fixed

| finding | resolution |
| --- | --- |
| F1: `json-bodies.ts` keeps a third hex digit emitter | folded: `hexDigitCodeUnit` takes the letter base. The same check found a classifier duplicate in `json-parse-string.ts`, folded into `hexDigitValue`. Left in the frozen legacy path: `native-strings-rewrite.ts`'s `hexNibble` (`RegExp.escape`) and `uint8-codec.ts`'s `__hex_char` / `__hex_digit` helper functions |
| F2: the four names listed twice | one list, `src/shared/contracts/realm-string-functions.ts`; the IR table is `satisfies Record<RealmStringFunctionName, …>`, so a name missing on either side is a type error |
| F3: "gc byte-identical" is not what was measured | reworded to Prepared standalone byte identity; the legacy body changes listed in full (Acceptance 3) |
| F4: stale JSDoc, narrating alias | the JSDoc of `lowerPreparedConversionCall` refers to the plan module instead of listing names; the `hexVal` alias is gone |
| F5: two slot tables in one body, `answer` a value beside makers | `stringScan(bindings, extra)` owns the one table; `answer` is a maker |

Found while fixing, in neither review: `check:compiler-boundaries` (run by the merge queue, not by the pre-push hook)
rejected the branch, because `escape-bodies.ts` was unclassified. Both new modules are now in
`scripts/compiler-boundaries.json`; inventory mode against main reports no error.

Measured on this head with main `cf1d8e8887` merged, against a checkout of `cf1d8e8887` (both run 2026-12-22, IR path,
standalone, 396 files: the 122 above plus `built-ins/JSON`, `built-ins/parseInt`, `built-ins/parseFloat`;
`benchmarks/results/esc-{base3,after3}-results-esc-{base3,after3}.jsonl`):

| file set | base | head |
| --- | --- | --- |
| the two ES5 targets | 0 / 2 pass | 2 / 2 pass |
| 35 files of `annexB/built-ins/{escape,unescape}` | 0 pass | 25 pass (19 `compile_error` → pass, 6 `fail` → pass) |
| 87 URI files | 0 pass | 0 pass, every status unchanged |
| 274 JSON / parseInt / parseFloat files | 184 pass | 184 pass, every status unchanged |
| pass → not-pass | — | none |

- `check:prepared-bytes`: the 805 rows of the two checkouts are identical (748 byte hashes, 29 refused, 28 threw).
- `tests/issue-8400-prepared-escape.test.ts`: 6 tests pass; the new one compares JSON.parse's `\uXXXX` digits with node.
- Regression tests: #7697, #3064, #4516, #5123, #2868, #7267, #7354 (truthiness), #1599 (runtime, carriers), #2933,
  #3769, #3518 (compiler boundaries, runtime providers) pass. Eight rows fail on both checkouts: `json.test.ts` (5) and one row of
  #2500 (host imports, gone with #8057), one of `issue-1599.test.ts` (expects a refusal main no longer makes), and
  the reviver row of #7771 (`RuntimeError` instead of a throw).

### Repair (2026-12-22, main `6e0105ee74` merged)

- `carrierKindOf`: main's `js.object.create-null` (#8463) and this issue's two contracts are both kept.
- Main's #8332 brought its own hex digit pair for Uint8Array (`nibbleOf`, `nibbleChar`). Both are now `hexDigitValue`
  and `hexDigitCodeUnit`, so the runtime still has one classifier and one emitter. `escape-bodies.ts` uses the
  instruction idioms that #8332 added to `emit-idioms.ts`.
- IR path, standalone, run `esc-after5` against `esc-after4` (the head before this merge): of the 396 files 215 pass
  (209 before), no pass lost. The six new passes are `JSON` files, which this issue does not touch (main's #8363
  landed `JSON.stringify`). The two ES5 targets pass; the 35 Annex B files are unchanged (25 pass).
- The 70 base64 and hex files of `built-ins/Uint8Array` in the same run: 66 pass. The other four are the two
  `ignores-receiver.js` (#8167) and the two `throws-when-target-is-backed-by-immutable-arraybuffer.js` (proposal
  files, not in #8332's list of 68).
