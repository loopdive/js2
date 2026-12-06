---
id: 7689
title: "Prepared path: a RegExp literal is an ordinary value in every expression position"
status: done
completed: 2026-12-03
created: 2026-12-02
updated: 2026-12-03
priority: high
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: [7369]
related: [7684, 7369, 7354]
# 2026-12-02: +1 line in addsAsObject, so the object lane's `+` operand proof answers "dynamic" for a RegExp literal
# instead of the ordinary pipeline's `$NativeRegExp` carrier (review round 1, item 4); no smaller form exists.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #7689 — A RegExp literal as a value in every expression position (acorn slice S1)

Stacked on [#7369](7369-prepared-regexp.md) R1 (PR #7722, `codex/7369-prepared-regexp-literals`, head
`b5dfedbe`), which gives the Prepared path the realm RegExp object, `RegExp.prototype.test` and `lastIndex`.
This PR goes to the queue only after #7722 has landed.

## Problem

Measured 2026-12-02 on #7722 head `b5dfedbe` merged with `origin/main` `d93a7ae7`, standalone, strict Prepared
entry, each probe run against node (`.tmp/re-run.mts`, `.tmp/re-run2.mts`; not committed).

1. **A literal is admitted in three positions only.** `nativeStaticRegExpBuilt`
   (`src/ir/regexp-literal-admission.ts`) answers the Prepared lane `true` for a `var` initializer, an expression
   statement and a `.test` receiver. Every other position is refused with "RegExp literal has no provider": an
   argument, an assignment or property right-hand side, a return value, an array or object element, a
   conditional or logical operand.
   - acorn 8.16.0 (`dist/acorn.mjs`): `planRegExpLiteral` with the lane's answers admits **8 of 15** literals
     (`.tmp/acorn-literal-admission.mts`). The seven refused ones are arguments: L279 `/ /g`, L3181 `/_/g`,
     L3317 and L3322 `/\r\n?/g`, L5886 and L5895 `/_/g`, L6119 `/^[0-7]+/`.
   - The value itself needs nothing new. With the position test removed, these agree with node: a literal passed
     as an argument, stored in and read from a property (`this.keywords = /…/`), returned, picked by `?:`, held
     in an array or an object literal, captured by a closure, compared with `null`.
2. **Found on the way, not fixed here: the compiler throws** `native source objects: missing RegExp storage`
   when a program calls `.test(…)` and every one of its RegExp literals sits in a function whose body became a
   run-time abort (the census mode). The legalization holds the RegExp family from the source text
   (`source-plain-objects.ts`: any literal token), so it writes the `RegExp.prototype.test` rung with
   `js.object.is-regexp`; the realm reserves the RegExp storage only for a non-empty literal table
   (`native-realm.ts`). Reproducer:
   `function mk(w){ return new RegExp(w.replace(/ /g, "|")); } var out = "" + mk("a b").test("a");`
   It is a defect of #7722's own two decisions and is reported to its owner (coordination PR #7526). The family
   cannot be decided from the lowered IR at legalization time, because legalization runs per unit
   (`program-source-units.ts`, `lowerUnitOnce`), and a fix in the realm (a storage for an empty table) edits
   files #7722 is still changing. This slice makes the crash rarer (fewer refused literals) and does not claim it.

Not in this issue, measured on the same head (see "Split" below): a top-level `/a/.exec("a")` is a named build
refusal (`dynamic operation js.closure.call:1 in a program that creates no function value has no Prepared
intrinsic`), `.source` and
`"" + re` trap in the realm's `unavailable` rows, every `new RegExp(…)` is refused, and
`String.prototype.replace / split / match / slice / charAt / substr / lastIndexOf` have no provider even for
string arguments (the realm serves only `trim`, `indexOf` and `charCodeAt`).

## Split of the acorn RegExp walls (lane L7689)

| Slice | Content | State |
| --- | --- | --- |
| S1 | this issue | done |
| S2 | `RegExp.prototype.exec` with the match array (`index`, `input`, captures) = #7369 R2; acorn calls it 12 times | dropped: the #7369 owner has it (#7526, 2026-12-02) |
| S3 | a RegExp argument of `String.prototype.replace / split / match` (acorn: 6 + 1 + 1 sites); needs the String.prototype provider for those methods first, which is not RegExp work | parked behind lane #7693 (String.prototype provider) |
| S4 | `new RegExp(str, flags)` over run-time strings (acorn L279 `wordsRegexp`, L5831); needs the run-time pattern compiler (`src/codegen/regex-runtime/`, about 3,200 lines) as pure builders | #7698 (context-free compiler), then #7699 (lowering) |
| — | `new RegExp` over strings with static provenance (acorn L42, L43, L243), module storage of a literal, `source` and flags | #7369 owner and Session B (coordination PR #7526, 2026-12-02) |

## Implementation Plan

### Target structure

| Concern | Module | Change |
| --- | --- | --- |
| Admission | `src/ir/regexp-literal-admission.ts`, `nativeStaticRegExpBuilt` | On a lane that answers `native-regexp-object`, a literal the engine compiles is built wherever it stands: the consumer test of that branch is removed, not extended. The literal-kind test comes first, so a static `new RegExp("a")` is not compiled there (the realm's literal table holds literals only). The module comment says so. `planRegExpLiteral` stays the one rule. |
| Other callers of the rule | `src/ir/from-ast.ts` | `lowerNewExpression` (`nativeStaticRegExpBuilt`): the literal-kind test keeps `new RegExp("a")` out on the object lane. `additiveOperandProof` answers `"regexp"` (the `$NativeRegExp` carrier, ordinary pipeline only) after `addsAsCarrier`; `addsAsObject` now counts a literal whose plan is `"ordinary"` as a realm object, so the object lane answers `"dynamic"` there. |

- **Reuses.** #7722's realm object, literal table, `create-regexp` rewrite and `test` rung, all unchanged. The
  value flows through the ordinary dynamic carrier (`irDynamic()`), which every position already accepts.
- **Duplicate removed.** None exists to remove; the change deletes a position test instead of adding one.
- **No new file, no new contract, no new capability, no realm body.**

### Code-quality acceptance

- `nativeStaticRegExpBuilt` loses the three-position test; no new branch in `select.ts` or `lower-generic.ts`;
  `from-ast.ts` gains only the `addsAsObject` term.
- No `loc-budget-allow` or `func-budget-allow` grant.

### Correctness acceptance

- `tests/issue-7689-prepared-regexp-values.test.ts` (`agreesWithNode`, sub-checks batched into one program per
  group): a literal as an argument, a property and assignment right-hand side, a return value, a `?:` arm, an
  array element, an object-literal value, a closure capture, a `null` comparison; `mk() === mk()` is `false`
  (each evaluation creates an object) and each object has its own `lastIndex`.
- acorn: `planRegExpLiteral` admits 15 of 15 literals (8 before).
- Refusal texts that move, and why, are listed in the Result. A literal the engine cannot compile stays the
  named build refusal.
- Bytes: `npm run -s check:prepared-bytes` identical to the base (#7722 merged with main) for every program
  without a newly admitted literal; `byte-diff-corpus --corpus sample` and `--corpus regexp` identical (the
  ordinary pipeline never answers `native-regexp-object`).

## Result

Measured 2026-12-02 on the lane head `b7e7507a` (the repaired #7722 head `7b371b5b` merged into this lane), standalone,
strict Prepared entry.

**Change.**
- `nativeStaticRegExpBuilt` answers a `native-regexp-object` lane by the literal-kind test, asked first, then the engine
  compile; the three-position test is gone. `planRegExpLiteral` shares the lane question (`realmRegExpLane`).
- `addsAsObject` (`from-ast.ts`) counts a literal planned `"ordinary"` as a realm object, so the object lane's `+`
  operand proof answers `"dynamic"`, not the ordinary pipeline's `"regexp"` carrier.
- `src/` against `7b371b5b`: `regexp-literal-admission.ts` +16 / −14, `from-ast.ts` +2 / −1. The one `from-ast.ts`
  line is granted above (`loc-budget-allow`).

**Compiler throw found on the way, fixed in #7722.** On #7722 heads `b5dfedbe` and `7b371b5b`,
`function k() { var r = /a/; return r; } k();` threw `PreparedIrProgramInvariantError: regexp literal support: stale
constructor occurrences`, and with this change so did `function k() { return /a/; } k();` (row 73 of the proving
programs). Cause: the occurrence-list check ran after the middle end, which inlines `k` into the top level and copies
its `create-regexp` call (selectors `[0, 0]` against a table of `[0]`). Reported on #7526; #7722 head `418b7646`
validates selectors across optimization. Re-measured 2026-12-03 on this lane with `418b7646` merged: the five
reproducers compile (`.tmp/stale.mts`), and `tests/issue-7689-prepared-regexp-values.test.ts` holds two of them as
ordinary rows that must compile and return.

**acorn 8.16.0** (`planRegExpLiteral` with the Prepared lane's answers): 15 of 15 literals admitted (base: 8 of 15).

**Tests** (`npx vitest run <file> --maxWorkers=1`, head):

| File | Head |
| --- | --- |
| `tests/issue-7689-prepared-regexp-values.test.ts` (new) | 7/7 |
| `tests/issue-7354-u-abort-bodies.test.ts` | 40/40 |
| `tests/issue-7364-prepared-named-refusals.test.ts` | 9/9 |
| `tests/issue-7354-f0-dead-top-level-bindings.test.ts` | 89/89 |
| `tests/issue-7354-h-script-var-dynamic-home.test.ts` | 57/57 |
| `tests/issue-7369-native-regexp-vm.test.ts` | 5/5 |
| `tests/issue-3791-ir-native-regexp-test.test.ts` | 9/9 |

`tests/issue-7106-regexp-literal-host-free.test.ts` fails 3 of 4 on `origin/main` `1eb1cc19` too, and on the lane
head with or without this change. It is unrelated and untouched.

**Moved expectations.**
- `ENGINE_REFUSED_REGEXP` (`/a{1001}/`, past the engine's repeat cap of 1000; `tests/helpers/prepared-node-agreement.ts`)
  is the literal that still refuses by name. The four files that need it all use it.
- `u-abort-bodies`: `UNLOWERABLE` is that constant, including the two flow-rule rows that hard-coded `var r = /a/;`.
  The three `delete v[v]` rows were already red on `origin/main` `1eb1cc19`: #7471 lowers `delete`, so no legalization
  refusal occurs. They now use `JSON.stringify(v)`, which still refuses in the legalization (`dyn.json_stringify`);
  a first substitute, `'a' in v`, stopped refusing when #7710 landed on main (2026-12-03).
- `7364-prepared-named-refusals`: one row refuses `ENGINE_REFUSED_REGEXP.exec`. `/a/.exec("a")` is pinned as its named
  build refusal (`js.closure.call:1 … has no Prepared intrinsic`).
- `f0-dead-top-level-bindings`: `+/a/` builds now and traps, unnamed, in the realm's `unavailable` RegExp.prototype
  rows; the row keeps its refusal with `ENGINE_REFUSED_REGEXP`.
- `h-script-var-dynamic-home`: the `return /a/` refusal row is dropped, with a pointer to the new test.
- New test: `"" + /a/` and `/a/.source` are pinned as unnamed run-time traps (`abortsAtRunTime`).

**Bytes.** `npm run -s check:prepared-bytes`, re-measured 2026-12-03: a `git archive` of #7722 head `418b7646` vs this
lane with it merged: 803 of
804 rows identical. Row 73 (`function k() { return /a/; } k();`, a newly admitted literal) is the one that differs:
on the base `k` is an abort body, on the head it creates the RegExp. `byte-diff-corpus` was not run because this checkout has no `test262/test`. Only
`src/ir/program-source-units.ts` (the Prepared lane) answers `native-regexp-object`, and
`supportsIrBackendTargetCapability` answers it `false`. So the ordinary pipeline does not reach the changed branches.

**Main merged (2026-12-03, `f005313d`).** #7722's two conflicts with #7716 (`dynamic-prototype-methods.ts`,
`native-realm-catalog.ts`) are resolved on this branch, both keep-both; the RegExp values, RegExp VM, arrays and
`prepared-array-join` test files pass on the merged tree (57 tests).

**Gates** (head): loc-budget, func-budget, coercion-sites, oracle-ratchet, dead-exports, compiler-boundaries and
typecheck pass. With `LOC_GATE_BASE=origin/main` (`1eb1cc19`), loc-budget passes with the grant (from-ast.ts
16953 → 16954), and func-budget passes.
