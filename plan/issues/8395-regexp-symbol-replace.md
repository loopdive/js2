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
   search it chooses. In a program that can reach Symbol.replace (`mayReplaceSymbolMethod`) it reads @@replace off the search value. That lookup and call is
   #8234's code from `dynamic-string-split.ts`, now shared (`string-symbol-protocol.ts`). A function replacement runs
   `replaceMatches`, so an own `exec` or a changed prototype is no abort there.

Duplicates removed: the lookup of @@split, the receiver step of the symbol methods, the code unit read of the String
iterator (`codeUnitAt`), the substring to native string pairs (`substringText`).

GetSubstitution exists twice after this: in Wasm over the matcher's capture positions (`realm-regexp-replace.ts`, the
fast path of `s.replace(/x/g, "…")`) and in the IR over values. The two read different data, and the fast path builds its
answer in one buffer.

Not in scope: a string replacement of a RegExp with an own property in a program that cannot reach Symbol.replace (still the
named abort: the general steps would be emitted at every `replace` call), `groups` that is a primitive whose wrapper the
program does not hold (named abort), a program with a `d` literal (its `exec` result lacks `indices`), and a string
search with a `$` template.

### Acceptance criteria

- The Symbol.replace files pass where the missing method was the only obstacle; no file that passed stops passing.
- Programs that neither replace with a function nor hold %Symbol% keep the bytes #8347 and #8389 give them, but for
  AdvanceStringIndex, whose surrogate read is now the String iterator's. (First written as "without @@replace and
  without a function replacement", which does not hold: see the sizes below.)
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
- Size of ordinary programs, in bytes. The first base is #8389 at c004da2c34, the second #8347 at 3e11fd831c; neither
  holds the other.

  | Program | #8389 | #8347 | This change |
  | --- | --- | --- | --- |
  | `"axbx".replace(/x/g, "y")` | 81,046 | 81,066 | 81,066 |
  | `"axbx".replace("x", fn)` | 59,757 | 59,777 | 59,777 |
  | `"axbx".replace(/x/g, fn)` | aborted | 94,802 | 96,189 |
  | `Symbol("a")` and `"axbx".replace(/x/g, "y")` | 96,038 | 93,537 | 101,555 |
  | `Symbol("a")` and `"axbx".replace("x", "y")` | aborted | aborted | 72,614 |
  | `Symbol("a")` and `/a/.test("a")` | 87,540 | 84,995 | 88,392 |
  | `[1][Symbol.iterator]()` and `/a/.test("a")` | 114,997 | 112,529 | 115,900 |
  | `Symbol("a")` and `split` with a RegExp and a string | 106,959 | aborted | 105,428 |

  A program that holds %Symbol% and a RegExp pays about 850 bytes for each row of the symbol methods: the realm seeds
  the method because a computed read of %Symbol% may reach its key (`heldSymbolKeyedValues`). A function replacement
  pays about 1.4 KB for the conversions and clamps a program's own `exec` needs. With the string search now answered,
  `Symbol("a")` and a RegExp replace grow by 5.5 KB.
- A Proxy as the RegExp aborts by name; the handling of one as `exec` or its result is #8389's.
- Named aborts that stay: a string replacement for a RegExp with a property of its own in a program that
  cannot reach Symbol.replace, a string search with a `$` template, a Proxy (callable or not) as the replacement, and a
  Proxy as `groups`.

### Review of 2026-12-22 (at 0e49d5df7e: not met, narrowly)

1. #8347's review fixes are merged (3e11fd831c): a function replacement without the argument-list reader is the named
   abort, and the reader is installed only in a program that holds the RegExp family.
2. The gate is the symbol a program can reach, not the word: `s.replace(…)` in a program that calls `Symbol("a")` no
   longer brings @@replace's algorithm, and `split` follows the same rule (`mayReplaceSymbolMethod`). A program that
   lists an object's symbol keys counts as reaching all of them. The remaining growth is in the table above.
3. A callable Proxy as the @@replace or @@split method is called; one that is not callable is the TypeError. A Proxy as
   the replacement would need an IsCallable that three callers share, and stays a named abort, as does `groups`.
4. The abort in `regexpSymbolReplace` is `abortAs`.
5. AdvanceStringIndex and the String iterator share `codePointWidth` (`string-operands.ts`).

Found on the way, unchanged by this PR and the same on #8389: converting the Array that `split` returns to a string
(`"x" + "a-b".split("-")`) is a named abort.

Re-run after the fixes, 2026-12-22, the same 222 files: 155 pass, as before them, and none that passed fails.

Re-check at 9edc3cde1d: `Symbol.prototype.constructor` is %Symbol% and was not counted, so a method under a computed
symbol read off it was missed without an abort. `regexpSymbolMethods` now counts `Symbol.prototype` as handing `Symbol`
on. The other ways to %Symbol% (a Symbol object, a symbol's own `constructor`, `globalThis.Symbol`, a computed name of
`getOwnPropertySymbols` or `ownKeys`) stop at run time before the method is asked.

### Review of #8431 (2026-12-22): two findings that arose here

1. `"a;b,c;d".split(/,/)` ignored a changed `RegExp[Symbol.species]`. Before this change a program that names `Symbol`
   looked the method up; since the gate asks for a reachable `Symbol.split` only, the realm's matcher answered for a
   species that is not %RegExp%. A reachable `Symbol.species` now counts as reaching `split`. The live lookup then aborts
   by name on a custom species (#8431 runs it). `match`, `search` and `replace` read no species.
2. Every `split` spelled as a property counted, so an unrelated `o.split` brought the lookup. Only a member of the
   identifier `Symbol` counts now (`Symbol.split`, `Symbol["split"]`). Checked with 35 ways to spell the key, for `split`
   and for `species`, and 23 programs that change the species: none answers wrongly. A program that calls `Symbol("a")`
   and has a property `split` shrinks from 107,921 to 106,609 bytes, one with a property `match` from 114,829 to 108,097;
   programs without `Symbol` keep their bytes.
