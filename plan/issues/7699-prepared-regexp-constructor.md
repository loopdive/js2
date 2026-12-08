---
id: 7699
title: "Prepared path: new RegExp(<string>[, <string>]) builds the realm RegExp object at run time (acorn S4b)"
status: done
created: 2026-12-03
updated: 2026-12-05
completed: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: [7698, 7715]
related: [7684, 7689, 7698, 7715, 7369, 7700]
# 2026-12-03: taken over from ttraenkler/L7689 (out of quota) by ttraenkler/L7699o on the lead's call.
---

# #7699 — `new RegExp(<string>[, <string>])` on the Prepared path

Stacked on two unmerged predecessors: #7715 (branch `claude/inspiring-gates-0vbz2g-7715`, PR #7761: realm RegExp
object, literal table, `.test`/`.exec`; itself on #7689 / PR #7733) and #7698 (branch
`claude/inspiring-gates-0vbz2g-7698`, PR #7743: the run-time pattern compiler as context-free body builders). The
base is their merge (`891c7241`); this PR goes to the queue only after both land.

## Problem (measured)

2026-12-03, base `891c7241`, strict Prepared entry (`prepared-program-required`, `--target standalone`,
`allowJs`, `skipSemanticDiagnostics`). Every acorn shape is refused or aborts:

| acorn site | Minimal shape | Today |
| --- | --- | --- |
| L42, L43 `nonASCIIidentifierStart/…` | `new RegExp("[" + s + "]")` (top level) | build refusal `unknown-class-construction: unknown class "RegExp"` |
| L279 `wordsRegexp` | `new RegExp("^(?:" + w + ")$")` (in a function) | same refusal (abort body in a function) |
| L243 `lineBreakG` | `new RegExp(lineBreak.source, "g")` (top level) | same refusal; and `lineBreak.source` alone **compiles but traps** (`unreachable`): the realm has no `RegExp.prototype.source` |
| L5831 `readRegexp` | `try { v = new RegExp(p, f) } catch (e) {}` (in a method) | abort body `unknown class "RegExp" in f` |

The engine exists: #7698 makes the run-time pattern compiler (`__regex_compile_dynamic_full`, 43 helpers + driver)
callable without a `CodegenContext`; its driver returns the same `__StandaloneRegExp` matcher struct a literal's
`[[RegExpMatcher]]` slot holds (#7715's `$RegExpObject`, field 6). What is missing is (a) the IR route for the
construction, (b) a realm contract that runs the driver and wraps the matcher in the realm object.

## Scope

In: `new RegExp(p)`, `new RegExp(p, f)` and the call form `RegExp(p[, f])` where `p` is not a RegExp object:
ToString(p) (undefined → `""`), flags undefined → `""` else ToString(f), run-time flag parse (unknown or duplicate
flag → SyntaxError), run-time pattern compile (invalid → SyntaxError a source `catch` catches), the result an
ordinary realm RegExp object (`%RegExp.prototype%`, brand, own `lastIndex` = 0) on which `.test`/`.exec` work.

Out, each an explicit run-time abort through the legalization's `b.abort` (no silent wrong answer):

- `p` a RegExp object (the IsRegExp / copy path, §22.2.4.1 steps 4–6);
- a pattern the run-time compiler does not model (its driver's `null`: `v` mode, `ERR_UNSUPPORTED` bails);
- `RegExp.prototype.source` / `.flags` / the flag getters: **split out** (see Follow-up). L243 therefore still stops
  at `lineBreak.source` after this PR; L42/L43/L279/L5831 are unblocked.
- `replace` / `split` / `match` (#7700, Codex Session B).

## Implementation Plan

### Route (IR, `src/ir/`)

1. **`RegExp` becomes a realm constructor.** `src/ir/program/builtin-prototype-keys.ts`: add
   `...constructors("regexp", ["RegExp"])` to `REALM_CONSTRUCTORS` and `regexp: "RegExp"` to `RealmFamilyNames`
   (the `RealmFamily` union already names `"regexp"`; fold the duplicate so the union is `keyof RealmFamilyNames |
   "math"`). With that, `new RegExp(…)` and `RegExp(…)` reach the legalization as a `RealmConstruction`, exactly as
   `Date` does; no new from-ast arm. Verify the from-ast route the way `new Date(x)` takes it; if `RegExp` still hits
   `unknown class` at `from-ast.ts` ~L8402 because the extern-class / static-RegExp checks run first, the fix is in
   the existing predicate (`nativeStaticRegExpBuilt`'s realm-lane early return), not a new arm.
2. **Legalization arm.** New `src/ir/program/dynamic-regexp-construction.ts`, sibling of `dynamic-date.ts`, same
   shape (`(b: ObjectStaticBuilders, instr: RealmConstruction, args) => IrInstr[]`), dispatched from the
   `realmConstruction` switch in `dynamic-value-legalization.ts` (`case "regexp"`). Body: `b.kindChain` over the
   pattern's kinds; an ordinary object with `REALM_BRAND.regexp` (`js.object.has-brand`) aborts; every other kind is
   `b.stringOf` (undefined → the constant `""`); flags likewise; then
   `realmCall("js.object.construct-regexp", [pattern, flags], r)`; a `null` answer aborts
   ("RegExp pattern outside the run-time compiler"). Reuses `realmCall`, `kindChain`, `stringOf`, `abort`,
   `selectorCall` — nothing new on the IR side beyond the arm.
3. **Contract.** `js.object.construct-regexp: (EXTERNAL, EXTERNAL) → EXTERNAL` in
   `ORDINARY_OBJECT_RUNTIME_FEATURES` / `_PROVIDER_IDS` (`manifest.ts`) and `DECLARATIONS`
   (`ordinary-object-callables.ts`); `native-realm-requirements.ts`: add it to the RegExp family's `contracts` and
   `creates` (so the prototype, brand and `lastIndex` key come with it). The `%RegExp%` catalog row's construct
   becomes available (`"unavailable"` → the native constructor), and the catalog tests
   (`tests/issue-3518-native-realm-requirements.test.ts`) are updated and **run**.

### Engine (backend / runtime)

4. **Reserve the pattern compiler in the realm.** In `src/backend/wasmgc/resources/`, a new
   `native-regexp-pattern-compiler.ts` (sibling of `native-regexp-vm.ts`, same reserve/fill shape) declares
   `__RxState` from `buildRxStateType`, reserves the `RX_FN_NAMES` helpers and the driver through #7698's
   `RxEnv.define` sink, and fills the driver with `buildRegExpPatternCompilerDriverBody` (`regexpTypeIdx` = the
   literal matcher carrier `literals.carrier`, `flattenFuncIdx` = the realm flatten, `afterCreate: []`,
   `throwSyntax` = the realm's SyntaxError (below)). `propertySpans: null` (`\p{…}` → `null` → abort), so no
   Unicode table is linked at run time; recorded as a limitation.
5. **Run-time flag parse.** A context-free body builder
   `src/runtime/wasmgc/values/regexp-pattern-compiler/flags.ts` (`buildRegExpFlagParseBody`: flat string →
   bits, or `-1` for an unknown/duplicate flag), using the bits in `contracts/regexp-bytecode.ts`. Legacy
   `regexp-standalone.ts` keeps its inline loop (gc/standalone bytes must not change); folding it into this builder
   is filed as a follow-up cleanup, not done here.
6. **The construct body.** `native-realm-regexp.ts`: reserve `__realm_regexp_construct(ext, ext) → ext` next to
   `__realm_regexp_create`. Factor the object build of `create` (initializer, prototype, storage fields, matcher,
   `struct.new`, own `lastIndex`) into one local helper taking the matcher instructions, so `create` (literal
   selector → `createMatcher`) and `construct` (flags parse + driver) share it — no second copy of the object
   layout. A `-1` from the flag parse and the driver's `throwSyntax` both throw the realm's SyntaxError (realm
   error constructor `SyntaxError` with message "Invalid regular expression", the way `builtinTypeError` throws a
   TypeError: if no SyntaxError builder exists, add the one parameterised builder next to `builtinTypeError`, not a
   second copy). The driver's `null` passes through as `ref.null extern` for step 2's abort.
7. **Contract row.** `native-source-objects.ts` `ROWS`: `"js.object.construct-regexp"` binds
   `regexp?.construct`, with `lastIndex` and the SyntaxError literals.

### What it reuses / removes

Reuses: #7698's builders (no copy of the 43 helpers), #7715's realm object and its `create` path, the legalization's
realm-construction dispatch, `realmCall`/`kindChain`/`stringOf`. Removes: the duplicated object build that a
separate construct body would otherwise need (one shared helper for `create` and `construct`).

### Code-quality acceptance

- The IR arm is one file beside `dynamic-date.ts` in the same shape, ≤ 120 lines; no new from-ast branch.
- No function over 80 lines added; no file grows past its LOC budget; no `*-budget-allow` grant unless the review
  agrees it cannot be split (then dated in this frontmatter).
- One object-build helper for `create`/`construct`; one flag-parse builder; no file under
  `src/runtime/wasmgc/values/regexp-pattern-compiler/` imports `src/codegen` or `src/backend`.
- New files classified in `scripts/compiler-boundaries.json` (`clean`, their layer).

### Correctness acceptance

- `tests/issue-7699-prepared-regexp-constructor.test.ts` (`agreesWithNode` / `abortsAtRunTime` /
  `throwsAsNode`), each acorn site as a minimal repro: L42/43 class from concatenation (incl. a non-ASCII
  range); L279 `wordsRegexp` in a function with a cache object; L5831 `try { new RegExp(p, f) } catch` with an
  invalid pattern (`"("`), an invalid flag (`"gg"`, `"x"`) and a valid one, `.test` and `.exec` and `lastIndex`
  on the result (`"g"`); `RegExp("a")` call form; `new RegExp(/a/)` aborts; a `v`-flag pattern aborts.
- `npm run -s check:prepared-bytes`: changes only where a program constructs a RegExp (listed in the Result);
  `scripts/byte-diff-corpus.mts --corpus sample` and `--corpus regexp` (default, standalone, wasi) against the
  base checkout: 0 differing rows.
- `tests/issue-7715-prepared-regexp-exec.test.ts`, `tests/issue-7689-prepared-regexp-values.test.ts`,
  `tests/issue-7369-native-regexp-vm.test.ts`, `tests/issue-6677-runtime-regexp-full-grammar.test.ts`,
  `tests/issue-3518-native-realm-requirements.test.ts`, `tests/issue-7364-prepared-named-refusals.test.ts` pass.
- acorn script form (brief repro) on the integration tree: the `unknown class "RegExp"` wall (A4) is gone.

## Follow-up (not in this PR)

- `RegExp.prototype.source` (and `flags`, `global`, …) as realm accessors on `%RegExp.prototype%`: needed by L243
  `new RegExp(lineBreak.source, "g")`. A run-time constructed `source` must be EscapeRegExpPattern'd (§22.2.6.13.1)
  at construction for the getter to be right; own issue.
- Fold legacy `regexp-standalone.ts`'s inline flag loop into `buildRegExpFlagParseBody` (byte-changing for the
  standalone lane; own reviewed change).
- Pre-existing gaps the acorn repros ran into, not RegExp-specific (each also fails on the base with `Date`, an
  object literal or a RegExp literal), to be filed: `var v = null; v = <dynamic>` refuses
  (`assignment to "v" (dynamic<tag:0>) got dynamic`, acorn L5831's exact shape: `var value = null; try { value =
  new RegExp(…) } …`); a computed read of a missing key of an ordinary object (`cache[words]`) traps;
  `RegExp.prototype.isPrototypeOf(x)` / `Date.prototype.isPrototypeOf(x)` trap; `/a/.hasOwnProperty("lastIndex")`
  traps.
- The remaining file-local `type Arm` copies under `src/ir/program/`: #7762 folds them into the alias this PR exports
  from `dynamic-value-chains.ts` (same name and place, so the two converge).

## Deviations

- **SyntaxError.** No realm SyntaxError builder existed: the invocation substrate's error pack built a TypeError and,
  behind a `rangeError: true` flag, a RangeError. The flag became one parameterised list, `raises:
  RaisedErrorName[]` (`native-errors.ts`, `native-invocation-substrate.ts`), fed by one table of raising contracts
  (`raisedErrors`, `native-realm-requirements.ts`, replacing `raisesRangeError`), which also pins `%SyntaxError%`
  where the Error family is held. `NATIVE_ERROR_TAGS` gains `SyntaxError: -13` (`BUILTIN_TYPE_TAGS` now reads it;
  same value). The throw is the one parameterised `builtinThrow` next to `builtinTypeError`, which now calls it.
- **Flow exemption.** The route needed no from-ast arm, but the flow rule refused the argument ("a dynamic value
  flows into string | RegExp without a conversion"): `realmBuiltinOperand` (`realm-static-call.ts`) now admits a
  direct RegExp constructor argument as it admits Date's and Array's.
- **The RegExp test** of the pattern is `js.object.is-regexp`, through the one predicate `isRealmRegExp`
  (`dynamic-regexp-test.ts`) that `exec`'s RequireInternalSlot also uses, not `has-brand`. IsRegExp's @@match read is
  not modelled: `Symbol` is not in scope on this path, so no object can carry @@match.
- **Named groups and `d`.** The realm's `exec` builds no `groups` and no `indices` (#7715 withholds `exec` from a
  program whose literal may need them). A constructed pattern is unknown at compile time, so where the program uses
  `exec` the construct body answers `undefined` for a `d` flag or a pattern that may name a group (the literal's test,
  `(?<` not followed by `=`/`!`, which over-approximates: `[(?<]x` matches too), and the arm aborts with its own
  reason, apart from the compiler's `null`. Without `exec`, such a RegExp is built and `test` works.
- **Helper reservation.** `RxEnv.define` now takes the helper's signature and a lazy body: the realm reserves every
  helper from its signature and builds each body once in the fill (the exception tag's index exists only then); the
  legacy adapter builds immediately (same order, same bytes). The four `define*` calls both linkers made are folded
  into `defineRegExpPatternCompilerHelpers` (`driver.ts`).
- **File name.** The flag parse and the named-group scan share `regexp-pattern-compiler/construction.ts` instead of
  a `flags.ts`.
- **Test shapes.** L279 is tested as acorn writes it (no cache; the results stored on an object), L5831 with `var
  value;` instead of `var value = null;` (see Follow-up).

## Review

Independent adversarial review of `9a8a6956`, 2026-12-03: **PASS WITH FINDINGS**. Each finding, fixed in the next
commit unless rebutted:

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | Helpers built twice against placeholder handles | Fixed: `RxEnv.define(name, signature, body)`; one build per body |
| 2 | Realm-error throw written twice (SyntaxError, step budget) | Fixed: `builtinThrow`, used through one `realmThrow` in `fillRealmRegExp` |
| 3 | `isRegExpPattern` duplicates `requireRegExp`'s check | Fixed: one `isRealmRegExp`, used by both |
| 4 | One abort label for three causes; scan over-approximates | Fixed: `undefined` answer and its own reason for the exec-result limitation; the over-approximation stated |
| 5 | Abort reasons unpinned; uncaught case unchecked; no `lastIndex` attributes | Fixed: reasons pinned (`runnerOptions`); node's SyntaxError asserted and a caught `instanceof SyntaxError`; descriptor `0`, writable, non-enumerable, non-configurable checked |
| 6 | IsRegExp's @@match | Fixed: comment at the check |
| nit | `construct && compiler`, impossible-case throw | Fixed: one `construction` record; the throw removed |
| nit | flatten / string types passed again | Fixed: the compiler exposes `flatten` and `layout` |
| nit | `fillRegExpPatternCompiler` two jobs, operands re-read | Fixed: `fillRealmRegExp` reads the operands once for the compiler, the object and the VM |
| nit | `construct` reserved outside the recipe | Fixed: a `constructs` declaration in `declareNativeRealmRegExpResources` |
| nit | pattern flattened twice | Fixed in the construct body (one flatten, shared by the scan and the driver; the driver's own flatten of a flat string is its identity case) |
| nit | `isRaisedErrorList` readability; `errors[0]!` | Fixed: positions compared explicitly; constructors looked up by name |
| nit | nine `type Arm` copies | This PR adds none: it exports the alias from `dynamic-value-chains.ts` as #7762 does; the rest fold there |

Lead reviewer RV-PR7773 on `6b993f72` (delta over #7761), 2026-12-03: **REQUEST_CHANGES** (correctness and bytes
clean). Fixed in the next commit:

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | A ninth `type Arm` | Fixed: `Arm` exported once from `dynamic-value-chains.ts`, where #7762 folds it; the arm imports it |
| 2 | `initializerString` and the Error constructors' message arm are one shape | Fixed: `unlessUndefined` in `dynamic-realm-calls.ts`, used by both (`present` receives the defined value, so the Error arm's `message!` is gone too) |
| 3 | `throwSyntax` passed two ways at the two fills | Fixed: both fills take the thunk |
| 4 | `dependencies.construction!` | Fixed: the RegExp fill's `construction` operands are required, passed unconditionally (thunks, read only by a construct body) |

`check:prepared-bytes` identical to the previous head (804 programs).

## Result

Files (lines added/removed against the base `9929f3db`, both commits):

| File | +/- | What |
| --- | --- | --- |
| `src/ir/program/dynamic-regexp-construction.ts` | +78 (new) | The legalization arm: ToString of pattern and flags, its three aborts |
| `src/ir/program/dynamic-regexp-test.ts` | +19/-8 | `isRealmRegExp`, shared with `requireRegExp` |
| `src/ir/program/builtin-prototype-keys.ts` | +3/-1 | `RegExp` in `REALM_CONSTRUCTORS`; `RealmFamily` folded |
| `src/ir/program/dynamic-value-legalization.ts` | +3 | `case "regexp"` |
| `src/ir/program/native-realm-requirements.ts` | +20/-9 | `REGEXP_CREATING`; `raisedErrors` table |
| `src/ir/realm-static-call.ts` | +4/-2 | flow exemption for a RegExp constructor argument |
| `src/ir/runtime/contracts/manifest.ts`, `ordinary-object-callables.ts` | +5 | `js.object.construct-regexp` |
| `src/runtime/contracts/native-realm-catalog.ts` | +4/-2 | `%RegExp%` construct `native`; `SyntaxError` tag; `RaisedErrorName` |
| `src/runtime/wasmgc/values/regexp-pattern-compiler/construction.ts` | +116 (new) | flag parse, named-group scan |
| `src/runtime/wasmgc/values/regexp-pattern-compiler/env.ts` | +23/-16 | `define(name, signature, body)` |
| `src/runtime/wasmgc/values/regexp-pattern-compiler/driver.ts` | +12 | `defineRegExpPatternCompilerHelpers` |
| `src/runtime/wasmgc/values/builtin-function-bodies.ts` | +10/-2 | `builtinThrow` |
| `src/codegen/regex-runtime/compiler.ts` | +13/-15 | uses both |
| `src/codegen/builtin-tags.ts` | +1/-1 | reads the SyntaxError tag |
| `src/backend/wasmgc/resources/native-regexp-pattern-compiler.ts` | +114 (new) | reserve/fill of `$__RxState`, 43 helpers, driver, checks |
| `src/backend/wasmgc/resources/native-realm-regexp.ts` | +124/-24 | `realmObject` shared by `create`/`construct`; `constructBody` |
| `src/backend/wasmgc/resources/native-errors.ts`, `native-invocation-substrate.ts` | +47/-29 | `raises` list |
| `src/backend/wasmgc/program/native-realm.ts` | +67/-37 | reserve wiring; `fillRealmRegExp` |
| `src/backend/wasmgc/program/native-string-values.ts` | +9/-2 | the carrier without a literal |
| `src/backend/wasmgc/resources/native-source-objects.ts` | +6/-1 | the contract row |
| `scripts/compiler-boundaries.json` | +19/-1 | the three new files, `clean` |
| `tests/issue-7699-prepared-regexp-constructor.test.ts` | +93 (new) | 8 tests |
| `tests/issue-3518-native-realm-requirements.test.ts`, `issue-7369-native-regexp-vm.test.ts` | +4/-1 | `%RegExp%` available; the #7369 refusal is now `replace`'s |

Tests (2026-12-03, after the review fixes): `issue-7699-prepared-regexp-constructor` 8/8 (abort reasons pinned),
`issue-7715-prepared-regexp-exec` 4/4, `issue-7689-prepared-regexp-values` 7/7, `issue-7369-native-regexp-vm` 9/9,
`issue-6677-runtime-regexp-full-grammar` 2/2, `issue-3518-native-realm-requirements` 25/25,
`issue-7364-prepared-named-refusals` 10/10, `issue-3518-native-string-error-resources` 11/11; before the fixes also
`issue-7106-lever-r` 104/104. `issue-3518-native-invocation-substrate` (7 failed), `issue-4262-error-substrate` (3)
and `issue-7350-b3e-number-radix` (7) fail tests that also fail on the base tree `9929f3db`.

Bytes, against a copy of the base `9929f3db`, after the review fixes: `npm run -s check:prepared-bytes` identical
(804 programs; none constructs a RegExp). `scripts/byte-diff-corpus.mts --compare --corpus sample`: IDENTICAL, 0 rows
differ (default 2,212 compiled + 493 failing on both, wasi 14 + 12). `--corpus regexp`: IDENTICAL, 0 rows differ,
6,478 identical binaries (default 2,159 + 532 failing on both, standalone 2,160 + 531, wasi 2,159 + 532).

## Inline object operands (2026-12-05)

A direct pattern or flags object can supply its own `toString` or `valueOf`. Its ordinary data fields hold JavaScript values, even when TypeScript gives the field a contextual library signature. Leave coercion to the existing RegExp constructor. Limit the flow rule to the first level of a literal passed to the pristine constructor or call.

On PR #7773 at `12e0f478e4dd`, all nine affected ES5 RegExp files failed compilation. With the change, all nine reached their tests through standalone WasmGC IR and six passed. The three remaining files (`S15.10.4.1_A8_T3`, `T4` and `T5`) trapped during property lookup. With the same change on the Acorn integration at `257e3d7d842d`, all nine passed. These are targeted file counts.
