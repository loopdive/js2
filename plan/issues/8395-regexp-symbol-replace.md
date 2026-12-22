---
id: 8395
title: "Expose RegExp.prototype[Symbol.replace] as a realm method"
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
depends_on: [8389, 8347]
related: [7700, 7931, 8234]
assignee: "ttraenkler/claude-lead"
---

# #8395 -- Expose RegExp.prototype[Symbol.replace] as a realm method

## Problem

On the Prepared path (`TEST262_COMPILER_PATH=ir`, standalone) `RegExp.prototype` holds no property under
`Symbol.replace`: a program that reads it stops at the run-time abort "a Symbol.replace key reaches an unmodelled
builtin object". The parts that exist answer only the realm's own `exec`: the matcher's search loop with
GetSubstitution over its own capture positions (#7700), and #8347's function replacement, which takes the realm's match
Arrays as they are. `String.prototype.replace` also stops in a program that names Symbol unless the search is a RegExp,
and for a RegExp that holds a property of its own.

## Measurements

Census of 2026-12-21/22 on main 16b7a835 plus #8403 (`prepared-census.mts --harness real`): 61 files under
`built-ins/RegExp/prototype/Symbol.replace/` and one under `String/prototype/replace/` stop at this abort. Eight more
under `Symbol.replace/` and `named-groups/` are in the ES2018 set.

## Implementation Plan

Stacked on two open PRs, both merged into this branch: #8389 (PR #8424, the table of the symbol methods and the shared
RegExpExec) and #8347 (PR #8414, the results loop, the splice and the function call). **Landing order:** #8424 (and
#8353 under it) and #8414 land first, in either order; this branch then merges main. If #8414 changes before it lands,
its `regexp-function-replace.ts` keeps only the function's call here, so its fixes to the loop or the splice are applied
in `regexp-symbol-replace.ts`. If it is dropped, this PR carries its commits.

1. **One algorithm** (new `src/ir/program/regexp-symbol-replace.ts`): §22.2.6.11 with nothing assumed of a result.
   `replaceMatches` is steps 7-16: flags, the results (#8347's `everyMatch` / `firstMatch`, moved here), then the
   splice, whose `readMatch` applies ToLength(length), ToString of `matched` and the captures and the clamp of `index`.
   What replaces a match is a parameter (`Replacement`).
2. **Two replacements:** `regexp-function-replace.ts` keeps the call of a function and its argument list; new
   `get-substitution.ts` is GetSubstitution over captures that are values, with ToObject of `groups`.
3. **Realm method:** one row in `REGEXP_SYMBOL_METHODS`, one entry in `REGEXP_SYMBOL_ALGORITHMS`. The receiver check and
   ToString of the argument that @@match and @@search had become `regexpSymbolMethod`, shared by all three.
4. **RegExpExec** (`dynamic-regexp-test.ts`): the arm inside `matchOrSearch` becomes `regexpExecution`.
5. **String.prototype.replace** moves out of `dynamic-regexp-test.ts` to `dynamic-string-replace.ts`, beside the string
   search it chooses. In a program that names Symbol it reads @@replace off the search value. That lookup and call is
   #8234's code from `dynamic-string-split.ts`, now shared (`string-symbol-protocol.ts`). A function replacement runs
   `replaceMatches`, so an own `exec` or a changed prototype is no abort there.

Duplicates removed: the lookup of @@split, the receiver step of the symbol methods, the code unit read of the String
iterator (`codeUnitAt`), the substring to native string pairs (`substringText`).

GetSubstitution exists twice after this: in Wasm over the matcher's capture positions (`realm-regexp-replace.ts`, the
fast path of `s.replace(/x/g, "…")`) and in the IR over values. The two read different data, and the fast path builds its
answer in one buffer.

Not in scope: a string replacement of a RegExp with an own property in a program that does not name Symbol (still the
named abort: the general steps would be emitted at every `replace` call), `groups` that is a primitive whose wrapper the
program does not hold (named abort), a program with a `d` literal (its `exec` result lacks `indices`), and a string
search with a `$` template.

### Acceptance criteria

- The Symbol.replace files pass where the missing method was the only obstacle; no file that passed stops passing.
- Programs without @@replace and without a function replacement keep their bytes.
- Code quality: the algorithm exists once, for the realm's `exec` and a program's; adding the method took one table row
  and one algorithm entry; no new unit exceeds the size budgets.

## Result

Census on the Prepared path, real harness, 2026-12-22, 222 files (Symbol.replace, named groups, String `replace` and
`replaceAll`, Symbol.split). Base: 3e9bc2ace1, that is main 14342e0bf5 with #8389 before its review fixes and #8347.

| Set | Base | This change |
| --- | --- | --- |
| `built-ins/RegExp/prototype/Symbol.replace/` (70 files) | 0 | 68 |
| all 222 files | 79 | 155 |
| passed before, fails now | | 0 |

- The two open Symbol.replace files stop elsewhere: `coerce-global.js` at printing an Array, `poisoned-stdlib.js` at a
  closure's capture of a loop variable.
- Bytes, six programs against the same base: `split`, `exec`, `test`, `match`, `search` and template `replace` without
  Symbol, and one that names only Symbol.iterator, are identical. A function replacement and programs that hand on
  Symbol differ.
- A Proxy as the RegExp aborts by name; the handling of one as `exec` or its result is #8389's.
- Named aborts that stay: a string replacement for a RegExp with a property of its own in a program without Symbol, and
  a string search with a `$` template.

