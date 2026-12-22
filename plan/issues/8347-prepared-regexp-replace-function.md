---
id: 8347
title: "String.prototype.replace with a RegExp search and a function replacement (Prepared path)"
status: done
created: 2026-12-21
updated: 2026-12-21
completed: 2026-12-21
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: regexp
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7700, 7931, 7979]
assignee: "ttraenkler/claude-es5"
---

# String.prototype.replace with a RegExp search and a function replacement

## Problem (measured)

On the Prepared path, `String.prototype.replace` with a realm RegExp runs only with a string replacement (#7700); a
string search takes a function replacement (#7931), a RegExp search does not: it is the run-time abort
"String.prototype.replace with a function replacement" (`dynamic-regexp-test.ts`). The realm's `js.object.regexp-replace`
loops over the matches and expands the template natively; it cannot call the program's function.

Cluster C-replace-fn of the ES5 residue (`.tmp/es5/sites/clusters.json`, main ab3684f3e6 plus Session B's open PRs,
2026-12-21): 6 files, all `built-ins/String/prototype/replace/` (`15.5.4.11-1`, `S15.5.4.11_A12`, `S15.5.4.11_A4_T1`
to `_T4`). Re-measured on main f7a235c5be (local standalone IR, `TEST262_COMPILER_PATH=ir`, quickjs eval engine, run
`before-targets`, 2026-12-21): 0 / 6 pass, every one at that abort in `<module-init>`.

## Implementation Plan

Target structure (§22.2.6.11 RegExp.prototype[@@replace] with a callable `replaceValue`, for the realm's own `exec`):

- **New module `src/ir/program/regexp-function-replace.ts`** (layer `ir-program`), beside `dynamic-string-replace.ts`
  and `regexp-global-match.ts`, in the same shape (one exported function, `functionReplace`, over
  `ObjectStaticBuilders`, `Arm`s and the realm's callables; the caller passes the continuation that chooses the
  results collector by the realm's global answer, behind its own guards):
  - the results of the realm's exec as one array: a non-global RegExp's one exec from `lastIndex` (0 or 1 element,
    `firstMatch`), a global RegExp's every match (`everyMatch`, below);
  - for each result (`indexLoop`): `matched` = ToString(Get(result, "0")), `position` = Get(result, "index"), the
    replacer arguments « matched, captures…, position, S » plus `groups` where it is not `undefined`, Call(replaceValue,
    undefined, that list), ToString of the answer, and the subject between the matches joined with it; the tail after
    the last match ends the string.
- **`dynamic-regexp-test.ts` `regexpReplace`**: the function arm (today the abort) goes through the same `ownProtocol`
  guard and the realm's global answer (`byGlobal`) as the string arm, then into the module.
- **Reuse, and the duplicates it removes:**
  - `regexp-global-match.ts`: `globalMatch`'s loop (lastIndex = 0, exec until `null`, AdvanceStringIndex past an empty
    match) becomes `eachGlobalMatch`, which visits each match with its matched string; `match` appends the matched
    string to its array, `replace` the result itself (`everyMatch`). `globalMatch` keeps only its collection and answer
    (the array, or `null` for none, through `wherePositive`). The `flags` read of `regexpMatchOrSearch`
    (ToString(Get(rx, "flags"))) becomes `flagsString`, which the global arm of replace reads for the unicode flag.
    `emptyArray` (`dynamic-array-like.ts`) takes the index slot a collecting loop appends at, so no caller writes the
    zero twice.
  - CreateListFromArrayLike is the dispatcher's `argument-list` with the caller's element read (#7979
    `listElementTest`): the replacer arguments extend the realm's match array in place (it never escapes). The program
    fact `reflectLists` becomes `argumentLists`, also set by a `replace` member whose call may pass a callable (any use
    but a call with no second argument or a string literal there) in a program that holds the RegExp family (without
    it no search value is a RegExp); `callsBuiltinsThroughValues` installs the caller for it. The same fact gates the
    function arm at the call site: a carried string literal has no known kind, so without the fact a callable
    replacement keeps the former abort ("with a function replacement") instead of an arm that would reference the
    caller's callables in a program without the caller (an emission failure).
  - `callbackCall` (`dynamic-realm-calls.ts`) gains the list form (`callbackCallWithList`, which builds its list only
    where the dispatcher runs), sharing the no-dispatcher abort (`dispatchedCallback`); `callWithList` moves there next
    to `callSpliced`, which now uses it.
  - `indexLoop`, `getIndex`, `lengthOfArrayLike`, `appendAt`, `createDataElement`, `getNamed`, `positions`,
    `stringLength`, `emptyText`/`appendText`: no new position, element, key or accumulation helper.
- The exec is the realm's (`ownProtocol`), so its results are the realm's arrays: their `length`, `index` and element 0
  are exact and the spec's provisions for a program's own exec are not written: neither the position clamps nor step
  15.m's `position ≥ nextSourcePosition` test, which the realm's results, in match order, always satisfy.
- `tests/issue-7700-string-regexp-replace.test.ts`: the function-replacement abort case goes; the prototype-exec case
  expected the kernel abort of a write to %RegExp.prototype%, which (#8150) no longer traps: the realm's global answer
  reports the changed prototype as shadowed, so that case now expects the shadowed abort (stale since #8150, failing
  on main).

Acceptance:

- the 6 census files pass; the ES5 and ES2015 files of `built-ins/String/prototype/replace` and
  `built-ins/RegExp/prototype/exec` (122) show no pass → not-pass;
- the Prepared output of programs without a function replacement stays byte-identical
  (`scripts/prepared-byte-identity.mts` on `origin/main` and on the branch, file-copy A/B: an empty diff);
- a focused regression test (`tests/prepared-regexp-replace-function.test.ts`) agrees with node on captures, absent
  captures, global and non-global searches, empty matches, named groups, the callback's `this` and the argument count,
  the ToString of the answer, the subject between matches, a built-in function as the replacement, a throwing
  callback and `lastIndex` after the call;
- quality: one global loop shared by `match` and `replace`; one callback-call helper family; no second list, flags or
  position helper; the `replace` fact names only the calls that may pass a callable.

## Results

Local standalone IR runs (`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`, quickjs eval engine, test262
b363f29d3c, 2026-12-21), before on main f7a235c5be (`before-targets`, `before-neighbours`), after on this branch
(`after-nb0`, `after-nb1`: two chunks with one compiler worker, `TEST262_COMPILE_TIMEOUT_MS=90000`, as the loaded box
killed the two-worker run):

| Set | Before | After |
| --- | --- | --- |
| Cluster C-replace-fn (6 files) | 0 / 6, all the abort in `<module-init>` | 6 / 6 |
| 122 neighbours (`String/prototype/replace` 47, `RegExp/prototype/exec` 75; ES5 + ES2015) | 101 pass, 15 fail, 3 compile_timeout, 3 compile_error | 110 pass, 9 fail, 3 compile_error |

Pass → not-pass: none. The 9 new passes are the 6 targets and the 3 `compile_timeout` rows of the before run
(`replace/name.js`, `exec/name.js`, `exec/S15.10.6.2_A10.js`), load artifacts of its 10 s retry ceiling. The 12 rows
still not passing are unrelated to replace's function arm: `cstm-replace-*` (a program's own @@replace, needs Symbol),
`exec` on a Number receiver (slice refusals), a BigInt literal, `failure-g-lastindex-reset` (a typed `() => number`
unit), `S15.10.6.2_A1_T9` and `_A2_T10` (built-in callers).

Checks: `tests/prepared-regexp-replace-function.test.ts` (5 cases) and `tests/issue-7700-string-regexp-replace.test.ts`
green; ratchet gates OK; compiler boundaries (inventory mode) OK; equivalence gate shard 1/8 "no new equivalence
regressions"; typecheck (tsgo) 0 diagnostics.

Left for a follow-up: `knownKinds` (`dynamic-value-chains.ts`) learns a carrier's kind from `box` only, so a native
string carried by `coerce.to_externref` (a literal argument) has no known kind; teaching it would let `holds` elide the
function arm at a literal site without the program fact.
