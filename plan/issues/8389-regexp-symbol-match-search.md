---
id: 8389
title: "Expose RegExp.prototype[Symbol.match] and [Symbol.search] as realm methods"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: RegExp well-known symbol methods
goal: ir-full-coverage
depends_on: [8234]
related: [7920, 8234, 8347]
assignee: "ttraenkler/claude-es2018-regexp"
---

# #8389 -- Expose RegExp.prototype[Symbol.match] and [Symbol.search] as realm methods

## Problem

On the Prepared path (`TEST262_COMPILER_PATH=ir`, standalone) `RegExp.prototype` holds no property under
`Symbol.match` or `Symbol.search`. A program that reads one (`re[Symbol.match]("abc")`,
`RegExp.prototype[Symbol.search].call(obj, s)`) stops at the run-time abort "a Symbol.match key reaches an
unmodelled builtin object". The algorithms themselves already exist: `String.prototype.match` and `search` run the
original @@match and @@search inline (`regexpMatchOrSearch`, #7920), including RegExpExec through a program's own
`exec`, the global loop and the lastIndex save and restore.

## Measurements

- Official IR run, main 16b7a835, 2026-12-21 (`ir-all.jsonl`): 53 files under
  `built-ins/RegExp/prototype/Symbol.match/` and 23 under `Symbol.search/` do not pass; 76 in all.
- Re-measured with the lock-free census on the base of this branch, see Result.

## Implementation Plan

Stacked on #8234 (PR #8353), which adds the first symbol-keyed RegExp method (`Symbol.split`) as a single catalog
row, a single rung and a single seeded symbol.

1. **Table** (new `src/runtime/contracts/regexp-symbol-methods.ts`): `REGEXP_SYMBOL_METHODS`, one row per
   method with its name, `length`, audit operations, catalog id, catalog key and symbol id. `split` is the row
   #8234 wrote by hand; `match` and `search` are two more. It lives beside `well-known-symbols.ts` and outside the
   catalog god-file, which shrinks by one line against #8234.
2. **Consumers of the table**, each one mapped line instead of one line per method:
   `native-realm-catalog.ts` (key type, the prototype's properties, the callable rows, the appended selectors),
   `native-realm-families.ts` (seeded symbol keys), `native-realm-requirements.ts` (`SYMBOL_KEYED_VALUES`),
   `dynamic-prototype-methods.ts` (identity rungs, from `REGEXP_SYMBOL_ALGORITHMS`). In `dynamic-symbol.ts` the
   owners left unheld shrink to `matchAll` and `replace`.
3. **Algorithm** (`src/ir/program/dynamic-regexp-test.ts`): split `regexpMatchOrSearch` into the receiver choice of
   the String methods and the shared `matchOrSearch(reg, subject)`, which is the original @@match / @@search. The
   new rung `regexpSymbolMatchOrSearch(method)` is: object check of the receiver (TypeError), ToString of the
   argument, `matchOrSearch`. No algorithm code is written twice and none is new.

Reuse: `matchOrSearch` (was the inline arm), `regexpSearchResult`, `globalMatch`, `execDispatch`, `programExec`,
`identityRung`. Duplicate removed: the per-method single rows of #8234 become table entries.

Not in scope: `String.prototype.match`/`search` in a program that names Symbol still abort (they would have to
read @@match of the argument); @@matchAll and @@replace are the next issues.

### Acceptance criteria

- The Symbol.match and Symbol.search files pass where their only obstacle was the missing method; no file that
  passed before stops passing.
- Code quality: adding a further symbol method (`matchAll`, `replace`) needs one table entry and one algorithm
  entry, with no new touchpoint in the catalog, the seeded keys, the requirements or the rung list. The match and
  search algorithm exists once.
- gc/JS-host output is not affected (the change is in Prepared-path modules and the native realm catalog).

## Result

Census (`scripts/ir-census/prepared-census.mts --harness real`), 2026-12-22, on the head of this branch after the
review fixes. The before column is main 7604be9a0b with PRs #8403 and #8415 for the first row and the official IR run
of main 16b7a835 (2026-12-21) for the second.

| Set | Before | After |
| --- | --- | --- |
| `Symbol.match/` and `Symbol.search/` (76 files) | 0 | 75 |
| RegExp and String files that passed and name `Symbol` or include a harness file (154) | 154 | 154, none lost |

Left: `Symbol.match/g-match-empty-coerce-lastindex-err.js`, refused by the front end ("a dynamic value flows into
() => number without a conversion").

### Review findings and answers

1. **A callable Proxy as `exec` was ignored** (the built-in `exec` ran; also in `test`, from before this issue).
   RegExpExec now calls it by its [[Call]] (`whereCallableProxy`, `proxyInvoke`). A receiver or an exec result that is
   itself a Proxy is a named abort: the reads after it are the realm's ordinary ones.
2. **Doc comment** of `identityRung` is back at its function.
3. **Rungs only where a value may be the method:** `ProgramObjects.regexpSymbolMethods` holds the names the source
   spells, all of them where `Symbol` is handed on. A program with `Symbol("a")` and a RegExp has no such rung.
4. **One receiver step** (`onObjectReceiver`) for `test`, @@match and @@search.
5. **Selectors** are listed one by one at the end of `NATIVE_INTRINSIC_SELECTORS`, so a new table row moves none.
6. Header comment, declaration order and this section.
