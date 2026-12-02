---
id: 7689
title: "Prepared path: a RegExp literal is an ordinary value in every expression position"
status: in-progress
created: 2026-12-02
updated: 2026-12-02
priority: high
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: [7369]
related: [7684, 7369, 7354]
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

Not in this issue, measured on the same head (see "Split" below): `.exec` aborts at run time, `.source` and
`"" + re` trap in the realm's `unavailable` rows, every `new RegExp(…)` is refused, and
`String.prototype.replace / split / match / slice / charAt / substr / lastIndexOf` have no provider even for
string arguments (the realm serves only `trim`, `indexOf` and `charCodeAt`).

## Split of the acorn RegExp walls (lane L7689)

| Slice | Content | State |
| --- | --- | --- |
| S1 | this issue | in progress |
| S2 | `RegExp.prototype.exec` with the match array (`index`, `input`, captures) = #7369 R2; acorn calls it 12 times | next, own issue, unless the #7369 owner takes it |
| S3 | a RegExp argument of `String.prototype.replace / split / match` (acorn: 6 + 1 + 1 sites); needs the String.prototype provider for those methods first, which is not RegExp work | own issue |
| S4 | `new RegExp(str, flags)` over run-time strings (acorn L279 `wordsRegexp`, L5831); needs the run-time pattern compiler (`src/codegen/regex-runtime/`, about 3,200 lines) as pure builders | own issue, large |
| — | `new RegExp` over strings with static provenance (acorn L42, L43, L243), module storage of a literal, `source` and flags | #7369 owner and Session B (coordination PR #7526, 2026-12-02) |

## Implementation Plan

### Target structure

| Concern | Module | Change |
| --- | --- | --- |
| Admission | `src/ir/regexp-literal-admission.ts`, `nativeStaticRegExpBuilt` | On a lane that answers `native-regexp-object`, a literal the engine compiles is built wherever it stands: the consumer test of that branch is removed, not extended. The module comment says so. `from-ast.ts` and `select.ts` are untouched: `planRegExpLiteral` stays the one rule. |

- **Reuses.** #7722's realm object, literal table, `create-regexp` rewrite and `test` rung, all unchanged. The
  value flows through the ordinary dynamic carrier (`irDynamic()`), which every position already accepts.
- **Duplicate removed.** None exists to remove; the change deletes a position test instead of adding one.
- **No new file, no new contract, no new capability, no realm body.**

### Code-quality acceptance

- `nativeStaticRegExpBuilt` gets shorter (the three-position test goes); no new branch in `from-ast.ts`,
  `select.ts` or `lower-generic.ts`; `src/` does not grow.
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

Measured 2026-12-02 on base `9e07963b` (#7722 merged into this lane), standalone, strict Prepared entry.

**Change.** `nativeStaticRegExpBuilt` answers a `native-regexp-object` lane with `ts.isRegularExpressionLiteral(expr)`;
the three-position test is gone. `src/`: +8 / −13 lines (one file). No grant.

**Blocker found (not fixed here, #7722's defect): a compiler invariant throw now reachable through `return /a/`.**
`function k() { return /a/; } k();` throws `PreparedIrProgramInvariantError: regexp literal support: stale constructor
occurrences` (`src/ir/program/regexp-literal-support.ts`). The literal table and its `create-regexp` calls are fixed by
`realizeRegExpLiteralCalls` before `optimizePreparedIrProgramIr`; the check afterwards reads the optimized functions,
where the call of a function whose result is discarded no longer holds the matching occurrence. The base throws the same
for positions it already admitted (`function k() { var r = /a/; return r; } k();`, `function k() { /a/; return 1; } k();`);
this slice adds `return` to the shapes that reach it. Proving-program row 73 is exactly this program.

**acorn 8.16.0** (`planRegExpLiteral` with the Prepared lane's answers): 15 of 15 literals admitted (base: 8 of 15).

**Tests** (`npx vitest run <file> --maxWorkers=1`, head):

| File | Head | Base |
| --- | --- | --- |
| `tests/issue-7689-prepared-regexp-values.test.ts` (new) | 3/3 | — |
| `tests/issue-7354-h-script-var-dynamic-home.test.ts` | 57/57 | 58/58 |
| `tests/issue-7364-prepared-named-refusals.test.ts` | 9/9 | 9/9 |
| `tests/issue-7354-f0-dead-top-level-bindings.test.ts` | 89/89 | 89/89 |
| `tests/issue-7354-u-abort-bodies.test.ts` | 36/40 | 34/40 |
| `tests/issue-7369-native-regexp-vm.test.ts` | 4/4 | 4/4 |

The four `u-abort-bodies` failures are on the base too and untouched: two `delete v[v]` rows (the legalization refusal
they expect no longer occurs) and two rows whose `var r = /a/;` #7722 already admits.

**Moved expectations.**
- `u-abort-bodies`: `UNLOWERABLE` is now `/a{1000000}/`, which the in-module engine does not compile (repeat too large),
  so every row keeps its named refusal. `/a/` builds in a `return`. This also fixes two base failures of the file.
- `7364-prepared-named-refusals`: `/a/.exec` and `/a/.source` build now; the refused literal is `/a{1000000}/`.
- `f0-dead-top-level-bindings`: `+/a/` builds now and traps, unnamed, in the realm's `unavailable` RegExp.prototype
  rows; the row keeps its refusal with `+/a{1000000}/`.
- `h-script-var-dynamic-home`: the `return /a/` refusal row is dropped; the returned literal is covered by the new test.

**Bytes.** `npm run -s check:prepared-bytes`, base vs head: 803 of 804 rows identical. Row 73
(`function k() { return /a/; } k();`, newly admitted literal) moves from `bytes` (`k` an abort body) to the compiler
throw above. `byte-diff-corpus` not run: this checkout has no `test262/test`. Only `src/ir/program-source-units.ts`
(the Prepared lane) answers `native-regexp-object`; `supportsIrBackendTargetCapability` answers it `false`, so the
ordinary pipeline cannot reach the changed branch.

**Gates** (head): loc-budget, func-budget, coercion-sites, oracle-ratchet, dead-exports, compiler-boundaries, typecheck
pass. With `LOC_GATE_BASE=origin/main` (`1eb1cc19`) two gates fail identically on the base, in a file this change does
not touch (#7722's growth): loc-budget `src/ir/from-ast.ts: 16968 > 16953 (+15)`, func-budget
`src/ir/from-ast.ts::lowerCall: 301 (> 300, +1)`.
