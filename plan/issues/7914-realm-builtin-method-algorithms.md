---
id: 7914
title: "Prepared path: the realm's built-in methods a dynamic call reaches (Array.prototype filter/map/…, String.prototype case/concat/search/match) as native callables"
status: in-progress
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
horizon: m
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/T-main-red
related: [7557, 7350, 7739, 7661]
# 2026-12-07: id reserved for ttraenkler/T-main-red by the lead (census bucket #4). Plan-only commit first; RV reviews.
---

# #7914 — built-in methods the realm's caller cannot call

## Problem (measured)

The Prepared-path census of 2026-12-07 ran on main `2f3b1b62` over the ES5 edition plus a 2,000-file sample of the rest
of the corpus. Its fourth-largest bucket is a run-time abort, "call through a value of a built-in the realm cannot call":
241 files, 153 of them ES5. In every one of the 241, that abort is the file's only compiled abort site. The census
report is in the T-main-red scratchpad, `census/report.md`.

The name is misleading. Most of these files are plain method calls on a dynamic receiver, `arr.filter(cb)`. The call's
[[Get]] reaches the realm's `%Array.prototype.filter%`. The method call has no rung named `filter`
(`heldBuiltinRungs`, `src/ir/program/dynamic-prototype-methods.ts`), so the dispatcher's built-in arm calls the realm's
built-in caller (`__realm_builtin_caller`, #7557: `src/ir/realm-builtin-caller.ts`, `src/ir/program/dynamic-builtin-call.ts`).
The caller's identity ladder has no rung for the method either, and ends in the abort.

**Which built-in, measured.** A probe was run on `2f3b1b62`. It was a local edit, never committed: it extended the
caller's fallback with one identity test per function id in `NATIVE_VALUE_INTRINSICS`, each aborting with its id. It
was run over the 241 files with `prepared-census.mts --harness real`. Files per callee (ES5 in parentheses):

| callee | files (ES5) | | callee | files (ES5) |
|---|---|---|---|---|
| Array.prototype.filter | 56 (42) | | Object.prototype.toLocaleString | 7 (7) |
| String.prototype.search | 16 (15) | | Array.prototype.reduce | 7 (0) |
| Array.prototype.lastIndexOf | 15 (1) | | Array.prototype.some | 7 (0) |
| Array.prototype.map | 13 (5) | | Array.prototype.toString | 6 (6) |
| Array.prototype.concat | 12 (11) | | String.prototype.localeCompare | 5 (5) |
| String.prototype.match | 12 (12) | | Array.prototype.splice | 5 (0) |
| Array.prototype.reduceRight | 11 (0) | | Array.prototype.toLocaleString | 3 (2) |
| String.prototype.concat | 9 (9) | | Array.prototype.values / slice | 3 / 3 (0) |
| String.prototype.toLowerCase / toUpperCase | 8 / 8 (8 / 8) | | Array.prototype.sort / toSorted | 2 / 2 (1 / 0) |
| String.prototype.toLocaleLowerCase / toLocaleUpperCase | 8 / 8 (8 / 8) | | 10 others, 1 file each | 10 (1) |
| not a catalogued function id (callee unidentified) | 5 (4) | | | |

By prototype: Array.prototype 150 files (68 ES5), String.prototype 78 (73), Object.prototype 7 (7), Number.prototype 1.

## Representation

The realm already gives each built-in one native callable value. The function object is the realm's
(`NATIVE_VALUE_INTRINSICS`). Its [[Call]] is the realm's built-in caller, one lifted function installed into the realm
(`js.closure.install-builtin-caller`), reached by every call through a value via the dispatcher's built-in arm. That is
the closure/function-value mechanism (`liftHelperFunction`, `emitClosureNew`, `emitCallablePack`); there is no per-site
mechanism to add. What is missing is the algorithms behind the caller's identity ladder.

Today a rung's algorithm is inlined at each method call that names it and again in the caller's body
(`dynamicPrototypeMethodCall`, `dynamicBuiltinCall`). With roughly 30 more algorithms that copying grows each named site.

**Decision proposed for RV:** each new built-in algorithm is a lifted function of the realm. Its body is the algorithm,
`(this, args) -> value`, made once per program by `liftHelperFunction`, as the caller itself is. A rung's `test` calls
that function where the callee is the built-in. The named site and the caller's ladder therefore share one body, and a
site holds one call instead of the algorithm. The Array family's six existing rungs (`pop`, `push`, `indexOf`, `join`,
`forEach`, `every`) move to the same shape in slice 1, so the family has one form.

The other families' existing rungs (String, Date, Object statics, Math, console) keep their inline form until their
slice. The follow-up is filed as its own issue when slice 1 lands, not left implicit.

If RV prefers the existing inline form, the alternative is to add the rungs inline as siblings. The gc output is
unaffected either way. The choice changes only the Prepared output size, which slice 1 measures for both forms on the
241 files before committing to one.

## Implementation Plan

Standalone only; no host import. Every algorithm is the spec's, over the realm's ordinary operations.

### Slice 1 — the Array callback family, copies and joins (138 files, 67 ES5)

- **`src/ir/program/dynamic-array-callback.ts`.** `arrayCallback(method)` already does forEach/every (§23.1.3.15, .6):
  snapshot the length, IsCallable, a live HasProperty per index.
  - Parameterise its per-index step by what the method accumulates: `filter` (CreateDataProperty into an ArraySpeciesCreate
    result, the realm's `Array` only), `map`, `some`.
  - `reduce`/`reduceRight` add the initial-value search and the direction, a parameter of the one index loop
    (`indexLoop`, `dynamic-index-loop.ts`). That is not a second loop.
- **`lastIndexOf`.** It becomes the backward direction of `arrayIndexOf` (`dynamic-array-index-of.ts`, `indexSearch`),
  one parameter, not a copy.
- **`concat`, `slice`, `splice`, `toString`, `toLocaleString`.**
  - `toString` is §23.1.3.36: `join` (`arrayJoin`) where `join` is callable, else `Object.prototype.toString`'s tag,
    which `dynamic-object-tag-call.ts` already answers.
  - `toLocaleString` is `join` over each element's `toLocaleString`.
  - `concat`/`slice`/`splice` are new rows in a new `dynamic-array-copy.ts`, sharing `lengthOfArrayLike`/`indexKey`
    (`dynamic-array-like.ts`).
- **Names.** `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS` (`native-realm-catalog.ts`) gains the names. `ARRAY_ALGORITHMS` stays
  the one table.
- **Out of slice 1:** `values`, `sort`, `toSorted`, `toSpliced`, `with`, `copyWithin`, `reverse`, `shift`. That is 12
  files, 1 ES5; they are listed for slice 4.

### Slice 2 — String.prototype without RegExp, and Object.prototype.toLocaleString (55 files, 53 ES5)

- **The rows.** `toLowerCase`, `toUpperCase` and their locale forms (one row each; locale-insensitive as the non-Intl
  realm allows: §22.1.3.28, .29), `concat`, `localeCompare` (code-unit order, the non-Intl definition), `codePointAt`,
  `trimStart`. They are rows of `string-method-algorithms.ts`'s existing `NativeStringMethod` table, which already does
  RequireObjectCoercible, ToString and argument conversion.
- **Case mapping.** It needs a native realm callable. It reuses the native-string case helpers that
  `string-method-surface.ts` names (`__str_toUpperCase` / `__str_toLowerCase`) as the realm's
  `js.string.to-upper` / `js.string.to-lower` features. The realm does not get a second case table.
- **`Object.prototype.toLocaleString`** (7, ES5 7) is §20.1.3.5, `Invoke(this, "toString")`. It is one row of
  `conversionMethods` (`dynamic-builtin-methods.ts`) beside `toString`/`valueOf`, and lands here.

### Slice 3 — `search` and `match` (28 files, 27 ES5)

These go through the realm's RegExp VM (`regexpExec`, `dynamic-regexp-test.ts`, the same protocol `replace` uses). The
slice is coordinated with #7739, which owns `RegExp.prototype` in the realm; it starts after #7739 lands.

### Slice 4 — the remainder

The 12 Array files above plus `String.prototype.normalize`, `String.prototype.bold` and `Number.prototype.toLocaleString` (15 files, 2 ES5), as yield allows. The 5 unidentified callees get re-probed after slices 1–3.

### Reuse and removal

- The one index loop, the one indexOf search (now two directions), the one string-method table, the one conversion
  table, the realm's caller (unchanged ABI).
- Removed: the inline copies of the Array rungs at named sites, under the proposed form.

### Acceptance

- **Correctness.**
  - Each slice turns its probe-attributed files from the abort to pass or to a later, named gap. Every such gap is
    listed in the PR.
  - No pass → not-pass on the ES5 edition (`check:edition-ratchet`).
  - The census bucket shrinks by the slice's file count.
  - Every algorithm has node-agreement rows in `tests/issue-7914-*.test.ts`. That includes the observable order of
    getters, `ToPropertyKey` and callbacks, an array-like `this`, a hole, a length shrunk mid-iteration
    (`15.4.4.20-9-*`), and a non-callable callback's TypeError.
- **Bytes.** gc byte identity IDENTICAL (`byte-diff-corpus`). Prepared byte changes are confined to programs whose realm
  holds the Array (or String) family, with the size change reported (median, max). acorn self-parse `run: completed`.
- **Code quality.**
  - Each new algorithm is a row or a parameter of an existing table or loop: forEach/every/filter/map/some/reduce* share
    one index loop; indexOf/lastIndexOf share one search; the string rows share one table.
  - No new module over the LOC budget and no `func-budget-allow`.
  - The fresh-context adversarial review gets the diff and this plan, asks for proof of duplication or inconsistent
    shape, and its verdict is recorded in the PR body.

## Measured yield

- **Upper bound.** 241 files, 153 ES5: the bucket's single-blocker count from the census.
- **What it does not show.** The probe identifies the first built-in each file reaches, not what follows it. A file may
  reach a second unheld built-in, or a later gap, after its first is answered.
- **Per slice.** Each slice re-runs the census over the 241 files and reports pass / new first gap. That measured yield
  replaces the bound here.
