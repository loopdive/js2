---
id: 7285
title: "IR: template-literal substitutions (`expr-template-substitution-family`)"
status: done
completed: 2026-12-06
sprint: current
created: 2026-11-06
updated: 2026-12-06
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
related: [7277, 7251, 7106, 7839, 7831, 7354]
assignee: "ttraenkler/T-main-red"
---

# IR: template-literal substitutions

## Problem

`expr-template-substitution-family` refuses an untagged template literal
whose substitution has no proven string/number/boolean family. Wrapped
stride-40 standalone ledger:

| substitution | main `8b349439` | with #7277 (`613751c2`) |
| --- | --- | --- |
| `expression` | 17 | 28 |
| `hex` | 14 | 14 |
| `s0` | — | 14 |
| `tag0` | 7 | 14 |
| `v` | — | 7 |
| `value` | 5 | 5 |
| `message` | 2 | 2 |
| **total** | **45** | **84** |

## Measurement (2026-11-06, the #7277 branch; nothing shipped)

Every refused substitution is a bare identifier. The census compiled
wrapped stride-40 files that contain a template or include a
template-heavy harness, standalone, `JS2WASM_IR_SHAPE_DIAG=1`. 79 refused
units:

| unit | where | substitution | kind of value |
| --- | --- | --- | --- |
| `testPropertyOfStrings`, `testPropertyEscapes` | regExpUtils.js | `expression` | a parameter; legacy slot is a non-null string after #7277, but the checker sees `any` |
| `printCodePoint` | regExpUtils.js | `hex` | a local, `codePoint.toString(16).toUpperCase().padStart(…)`: a dynamic method chain |
| `__js2wasm_lf_*` (6 units) | the runner's Intl locale-fallback shim | `s0`, `tag0`, `v`, `value` | parameters / locals: string or dynamic |
| `verifyFormatParts`, `checkSettledPromises` | testIntl.js, promiseHelper.js | `message` | a parameter, `string \| undefined` (dynamic) |

**Yield.** No file has a template refusal as its only legacy unit: 0 of
79. The files that contain one carry 5–39 legacy units each (42 files ×
7, 24 × 38, 6 × 39, 6 × 17, 1 × 5). Whole-file zero-legacy yield from this
family alone is **0**.

**Probe of the cheapest admission.** The draft was not shipped. When a
substitution is an unmutated parameter whose claim resolved `string` or
`f64` (the #7277 projection), `templateSubstitutionFamily` would answer
that family, through a `currentStringParamNames` sibling of
`currentNumericParamNames`. Effect in the census:
- 11 of the 14 `testPropertyEscapes` move on to their next refusal (the
  for-of local `symbol`);
- `__js2wasm_lf_kind` / `__js2wasm_lf_case` move on to
  `call-graph-closure`.

No unit became IR-emitted: 0 units, 0 files.

**Dynamic substitutions** (`hex`, `symbol`, `v`, `tag0`, `value`, `message`)
would need two things:
1. A move-only scan arm for `TemplateExpression`. Today a dynamic
   substitution falls into the conservative `subtreeTouchesDynamic` tail.
   The selector's template arm also refuses before that scan runs.
2. A ToString that matches legacy exactly. Legacy's template span calls
   `emitToString(…, "string")`, which on the native lanes checks for a boxed
   Boolean first (`__typeof_boolean` → "true"/"false") and only then calls
   the string-hint `__extern_toString` (`src/codegen/coercion-engine.ts`).
   The IR's `dyn.to_string` (`src/ir/integration.ts`, `emitToString`) calls
   `__extern_toString` directly, with no Boolean pre-check. The comment there
   says a linked provider can rebuild a Boolean into a caller-local box, so
   the two can differ for a dynamic Boolean. That must be reconciled
   (shared, or proved equal) before a dynamic substitution reuses it.

## Plan (when a later slice makes it pay)

1. `templateSubstitutionFamily` reads the claim's resolved parameter kinds
   (string / f64) for an unmutated parameter. This is the draft above:
   about 14 lines, no new import.
2. Give the dynamic ToString one engine. Either `dyn.to_string` lowers
   through legacy's `emitToString` arm, Boolean pre-check included, or a
   probe proves the pre-check redundant for every carrier the IR can hold.
3. Add a `TemplateExpression` arm to the move-only scan: each span is
   scanned as dynamic or concrete, and the result is a concrete string. The
   selector's template arm defers a dynamic-shaped substitution to that scan.
   from-ast's `templateSubstitutionToString` adds `dyn.to_string` for a
   dynamic carrier. No new sibling arm: it extends the existing
   string/number/boolean conversion.
4. Validation: typed corpus byte-identical; ledger A/B; standalone + gc
   test262 A/B incl. 50 `language/expressions/template-literal` files;
   adversarial probes per kind (`-0`, `NaN`, `1e21`, objects, a throwing
   `toString`, a boxed Boolean, left-to-right side effects).

The unlock is upstream: regExpUtils' `printCodePoint` / `testPropertyEscapes`
need the dynamic method chain and for-of over a string; the Intl shims need
their callees. Revisit when those land.

## Measured payoff (main `ee7d6e59` and nightly run 47597937260 on `aabc9132`, 2026-12-06)

Measured with `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir`, the Prepared whole-program path.

- **121 tests** (114 `built-ins/RegExp/unicodeSets`, 7 `built-ins/RegExp/property-escapes`), unmasked by #7831 slice 1
  (#7892), stop in the harness `regExpUtils.js` `testPropertyOfStrings`. Two local probes on `ee7d6e59` edited an
  uncommitted copy of the harness. With the two `for … of` loops as index loops, all 121 stop at this issue's refusal
  (`template substitution lowered to dynamic`). With the two failure messages also plain strings, **121 / 121 pass**.
  **Dependency:** these 121 need both this issue and #7839 (for-of over a dynamic iterable); neither alone moves them.
- **15 tests** in `language/expressions/template-literal` stop first at this refusal on the nightly run: 9
  compile_error in `<module-init>` (e.g. `literal-expr-obj.js`, `literal-expr-method.js`), 6 aborts in a module-init
  closure (the `*-tostr-error.js` family).

Floor: 121 + 15 = 136. Tests stopped earlier by another refusal are not counted.

## Implementation Plan (Prepared path, 2026-12-06)

**Finding that narrows the old plan.** The Prepared path does not run the selector (it shares only
`lowerFunctionAstToIr` with the ordinary pipeline), so its refusal is the from-ast one alone:
`templateSubstitutionToString` (`src/ir/from-ast.ts`) asks `carrierStringFamily`, which calls every carrier that is not
a string or a branded boolean `"number"`; `lowerPrimitiveToString` finds no scalar in a `dynamic` carrier and the
function throws. No number provider is missing: the message names the wrong cause.

The Prepared path already has the one dynamic ToString engine the old step 2 asks for: `dyn.to_string`, which
`legalizeDynamicValues` (`src/ir/program/dynamic-value-legalization.ts`) rewrites to `stringOf`
(`src/ir/program/dynamic-value-chains.ts`). It is spec ToString: a primitive per kind, an object or function through
ToPrimitive with the **string** hint (toString before valueOf), a user method's throw propagating. `String(v)` uses it
today (`toStringOfOperand`, from-ast). The Prepared carrier is an `externref` with booleans as a boxed kind printed
`"true"`/`"false"`, so legacy's boxed-Boolean pre-check (the old step 2's concern) has no counterpart to reconcile on
this path: a `new Boolean` wrapper is an object and goes through ToPrimitive, as the spec says.

**Change (one module, `src/ir/from-ast.ts`).** `templateSubstitutionToString` gains a `dynamic` arm, on the Prepared
dynamic lane only (`functionObjects.onPreparedDynamicLane(cx.resolver)`), that emits `dyn.to_string`, the same op
`toStringOfOperand` uses for `String(v)`. Off that lane a dynamic carrier keeps its refusal, so the ordinary pipeline
(gc and ordinary standalone) is unchanged by construction.

- **Reuses:** `emitDynToString` and its legalization; the existing span loop keeps left-to-right evaluation, each span
  converted before the next is evaluated.
- **Does not use:** the `+` path (`__ir_dyn_add`), whose ToPrimitive uses the **default** hint (valueOf first); for an
  object with both methods `${o}` and `"" + o` differ.
- **Deferred, out of this slice (accepted by the project lead, 2026-12-06):** the old steps 1 and 3 (selector family from parameter kinds; a `TemplateExpression`
  arm in the move-only scan) widen ordinary-pipeline claims, including the JS-host lane, against the standalone-only
  direction. Step 2's Boolean reconciliation is needed only if they are taken up.
- **Message:** the refusal that remains for a non-dynamic carrier with no conversion names what it is, not a missing
  number provider.

**Acceptance — correctness.**
- A new `tests/issue-7285-prepared-dynamic-template.test.ts` agreeing with node (run with node's answer and with a
  wrong one): an object with own toString; with both toString and valueOf (→ toString's result); `{}` →
  `"[object Object]"`; a toString that throws (the template throws, later spans not evaluated); `null`, `undefined`, a
  boolean, a number, a string through a dynamic carrier; left-to-right side effects across spans.
- test262 on the Prepared path: the 15 `template-literal` tests above move; no ES5 pass → not-pass; the 121 are
  re-measured together with #7839.
- gc byte-diff (`scripts/byte-diff-corpus.mts --corpus sample`) and `scripts/prepared-byte-identity.mts` identical
  outside programs that had this refusal.

**Acceptance — code quality.**
- No new ToString path: `dyn.to_string` stays the only dynamic ToString, and the new arm is one branch in the existing
  conversion, not a sibling function.
- No change in `select.ts`; nothing JS-host.
- Size budgets unchanged in spirit (from-ast.ts net growth a few lines); a fresh adversarial review before release.

## Result (as built, 2026-12-06)

- `src/ir/from-ast.ts` `templateSubstitutionToString`: one branch, a `dynamic` carrier on the Prepared dynamic lane
  emits `dyn.to_string`. The remaining refusal says `whose ToString is deferred` instead of naming a number provider.
  from-ast.ts net +0 lines (the doc comments were folded).
- `tests/issue-7285-prepared-dynamic-template.test.ts`: 9 rows agreeing with node (each also run with a wrong answer):
  own toString; toString before valueOf; `{}`; toString returning an object; `null`/`undefined`; primitive wrappers;
  boolean, `-0`, `1e21`, `NaN`, string; a throwing toString stops later spans; left-to-right conversion.

**test262** (local Prepared run, base main `cbeeaf7c` vs this branch, 2026-12-06), the 137 tests whose program holds this
refusal anywhere (the 121 RegExp tests plus every nightly row naming it):

| | pass | fail | compile_error |
|---|---|---|---|
| base | 0 | 128 | 9 |
| this branch | 15 | 122 | 0 |

0 pass → not-pass. The 15 are the `language/expressions/template-literal` tests (9 compile_error → pass, 6 fail →
pass). The 121 RegExp tests now stop at #7839's refusal (`for-of iterable type dynamic`), as the dependency predicts;
1 other test keeps its run-time trap. A program without this refusal lowers exactly as before, so no other test262 row
can move.

**Bytes:** `scripts/prepared-byte-identity.mts` 805/805 identical; gc `byte-diff-corpus.mts --corpus sample` IDENTICAL
(2,226 binaries). **Acorn:** M1 (`--self-parse`) and M2 (`--self-parse --form module`): exit 0, 865 checks, 0 abort
bodies, run completed. **Node 25.9.0:** the new test file 9/9.

## Review

Fresh adversarial review of `5de30a3c`: **PASS WITH NITS**, no wrong answer (wrappers, `-0`, inherited toString,
nested templates, BigInt, a throwing toString, ordering match node; arrays, functions and Dates abort; Symbol and
`Symbol.toPrimitive` programs refuse at compile time; tagged templates unaffected). Disposition:

1. Doc called `dyn.to_string` "`String(v)`'s": fixed to §7.1.17 ToString. `String(sym)` versus `` `${sym}` `` will
   differ once the carrier has a symbol kind; today none reaches it (`toPrimitive` refuses programs naming `Symbol`).
2. Only the dynamic arm is shared with `toStringOfOperand`: kept. Sharing its boxing of concrete carriers would change
   ordinary-pipeline output; probes show no outcome difference today.
3. Refusal text overstated: now `whose ToString is deferred`.
4. Stale `lowerTemplateExpression` doc: fixed.
5. Missing results: this section.
6. Test gaps: a primitive-wrapper row added; the ordinary pipeline's refusal is held by the gc byte-diff, not a row.
