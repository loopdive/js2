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
2. **The compiler throws** `native source objects: missing RegExp storage` when a program calls `.test(…)` and
   every one of its RegExp literals sits in a function whose body became a run-time abort. The legalization
   holds the RegExp family from the source text (`source-plain-objects.ts`: any literal token), so it writes the
   `RegExp.prototype.test` rung with `js.object.is-regexp`; the realm reserves the RegExp storage only for a
   non-empty literal table (`native-realm.ts`). Reproducer:
   `function mk(w){ return new RegExp(w.replace(/ /g, "|")); } var out = "" + mk("a b").test("a");`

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
| Family fact | `src/ir/program/regexp-literal-support.ts` | One exported walk, `regExpLiteralUses(functions)`, returns the `extern.regex` instructions without a provider, with their function. `realizeRegExpLiteralCalls` (`program-prepare-ir.ts`) calls it in place of its inline loop. |
| Legalization input | `src/ir/source-dynamic-contracts.ts`, the `legalize` callback | The program it hands to `legalizeSourceDynamicValues` holds the `regexp` family only when `regExpLiteralUses(functions)` is non-empty: a RegExp can exist only where a creation survived lowering. This is #7369's "the family is held when the table is non-empty". No realm change: storage and rung then agree by construction. |

- **Reuses.** #7722's realm object, table, `create-regexp` rewrite and `test` rung, unchanged. The `extern.regex`
  walk already written in `realizeRegExpLiteralCalls`.
- **Duplicate removed.** The inline collection loop in `realizeRegExpLiteralCalls` becomes the shared walk; no
  second walk is written for the family fact.
- **No new file, no new contract, no new capability, no realm body.**

### Why not the realm

The alternative for problem 2, a RegExp storage reserved without a table (an empty matcher constructor) or an
`is-regexp` that answers `false`, adds a branch for a program that cannot create a RegExp. Deciding the family
from what the IR holds removes the case instead.

### Code-quality acceptance

- `nativeStaticRegExpBuilt` gets shorter (the three-position test goes); no new branch in `from-ast.ts`,
  `select.ts` or `lower-generic.ts`.
- Exactly one walk over `extern.regex` instructions in `src/ir/`.
- No `loc-budget-allow` or `func-budget-allow` grant.

### Correctness acceptance

- `tests/issue-7689-prepared-regexp-values.test.ts` (`agreesWithNode`, sub-checks batched into one program per
  group): a literal as an argument, a property and assignment right-hand side, a return value, a `?:` arm, an
  array element, an object-literal value, a closure capture, a `null` comparison; `mk() === mk()` is `false`
  (each evaluation creates an object) and each object has its own `lastIndex`.
- The crash reproducer compiles; its `mk` is a run-time abort and nothing throws in the compiler.
- acorn: `planRegExpLiteral` admits 15 of 15 literals (8 before).
- Refusal texts that move, and why, are listed in the Result. A literal the engine cannot compile stays the
  named build refusal.
- Bytes: `npm run -s check:prepared-bytes` identical to the base (#7722 merged with main) for every program
  without a newly admitted literal; `byte-diff-corpus --corpus sample` and `--corpus regexp` identical (the
  ordinary pipeline never answers `native-regexp-object`).

## Result

(filled in by the PR)
