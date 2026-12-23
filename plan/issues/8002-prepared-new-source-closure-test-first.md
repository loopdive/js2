---
id: 8002
title: "Prepared `new`: test for a source function first when one built-in identity remains"
status: done
created: 2026-12-15
updated: 2026-12-16
completed: 2026-12-15
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7979, 7557]
assignee: "ttraenkler/claude-perf"
reasoning_effort: high
---

# Prepared `new`: test for a source function first when one built-in identity remains

Since #7979 every `new F()` on the Prepared standalone path makes four more
runtime calls in a program that holds exactly one built-in whose construct
call throws. Acorn is such a program (it holds `BigInt`), and one warm
self-parse runs `new` 41,132 times.

## Problem

`constructChain` (`src/ir/program/dynamic-function-operations.ts`) decides
whether the callee of `new` has a construct behaviour. #7979 narrowed the list
of built-ins it compares against (`thrown`) to the ones the catalog marks
constructible but whose construct call throws: `Symbol` and `BigInt`. The
cheap path, one layout test that says "this is a source function, so it is
none of those built-ins", is taken only when `thrown.length > 1`. With one
entry the chain compares the callee with that built-in directly, and one
comparison is a getter call, `__js_strict_eq` and the three kind tests inside
it: five calls where the layout test costs two (the test and one
`NR:builtins:match` call inside it, see Result).

## Measurement

One warm self-parse of Acorn 8.16.0, raw module, exact function-entry census
(`census-helpers/census.sh`, Claude lane, 2026-12-15):

| Per warm parse | `c44cbb9c41` (before #7979) | `8e6d1c1065` |
| --- | ---: | ---: |
| `js.object.has-source-closure-layout` | 41,132 | 0 |
| `builtins:%BigInt%:getter` | 507 | 41,639 |
| `__js_strict_eq` | 577,197 | 618,329 |
| `__typeof_number` / `_boolean` / `_bigint` | 1,522,922 / 1,317,759 / 1,166,246 | 41,132 more each |
| Function entries, total | 21,797,346 | 21,492,118 |

The getter's 41,639 calls come from eleven callers: the ten closures that run
`new` make 41,132 (the largest six 23,046, 9,422, 5,364, 1,719, 1,375 and 169)
and the realm's built-in caller makes 507. Expected effect of this change, by
arithmetic on the table: 164,528 fewer function entries per warm parse
(0.77 %). The measured value is reported under Result.

## Implementation Plan

Target structure: the change stays inside `constructChain`. No new helper, no
new module, no new runtime operation.

1. Take the layout-first path whenever the program has source functions and
   `thrown` is not empty (`thrown.length > 0` instead of `> 1`). The path is
   already correct for any length: after the bound-function test a source
   closure cannot equal a realm built-in, and its own constructor bit still
   separates constructors from accessors and arrow functions.
   _Superseded by the Result:_ the code tests no `objects.functions` flag, so
   the path is taken whenever `thrown` is not empty, with or without source
   functions (the built-in caller alone sets the flag).
2. If the `else` arm is then reachable only without source functions, say so
   in its comment; do not keep a branch that cannot occur.

Acceptance criteria:

- Correctness: in a program with source functions that holds only `BigInt`
  (and one that holds only `Symbol`), `new BigInt(1)` through a value throws
  a `TypeError`, `new` on an arrow function and on a getter throws a
  `TypeError`, `new` on a source constructor and on a bound constructor
  works. New test file `tests/issue-8002-new-source-closure-first.test.ts`;
  one case counts the calls statically: the legalized body of `new F()` in
  such a program holds the layout test and no identity test on the path a
  source function takes.
- `tests/dogfood/acorn-prepared-standalone-corpus.mjs`: 23 of 23 exact ASTs
  and 2 of 2 public APIs.
- Census on the head and on its base, both reported: the five counters above
  return to the `c44cbb9c41` column.
- JavaScript-environment output byte-identical (legalization does not run
  there).
- Code quality: no new branch, helper or parameter; the function does not
  grow.

## Result

`constructChain` takes the layout-first path when `thrown.length > 0` (was `> 1`); the comment says why one
identity test is already worth skipping.

After the review of PR #8078 two more changes, both without a byte change:

- The `else` arm and the `objects.functions` tests around `thrown` are gone. Every id in `nonConstructors` is held
  through a rung that installs the built-in caller, which sets `objects.functions`; so without that flag the list is
  empty and the arm could only add nothing, and with it the arm added nothing once `> 1` became `> 0`. The
  comment states that invariant, and the stale line "the held builtin identity checks also work in programs that
  declare no source function objects" is removed. The delta review found the same for the bound-function test:
  holding `bind` installs the built-in caller too, so its `objects.functions` check goes as well.
- The layout test followed by a branch was written out three times: here, at `Reflect.construct`'s target and at a
  bound function's target. It is now one helper, `whereSourceClosure`, next to `whereFunction`, which the plan's
  "no new helper" did not foresee: the review asked to fold the duplicate rather than file it. From base `d8b6649902`
  to `454fb6f045` (line spans from the TypeScript AST, as `check-func-budget` counts them; `.tmp/r3-8078/spans-*.txt`):
  `constructChain` goes from 45 to 39 lines, `reflectConstruct` from 40 to 38 and `boundConstruct` from 25 to 19. The
  file stays at 471 lines: the helper and its doc comment take the 14 lines the three sites give up. Main `32824118aa`
  and the merge `2964b7fc60` differ the same way, with the file at 472 lines on both (#8013 added one line). The second
  merge, `cc56c8b57b` (main `e6d1a5850d`), leaves the file unchanged.
- Both review fixes were checked against the head before them, `ff450e3e26` against `272b96dfc8` and `454fb6f045`
  against `ff450e3e26` (`.tmp/r3-8078/ab-ff450e3e26/` and `ab-454fb6f045/`; `.tmp/` paths are in the Claude lane's
  worktree): `scripts/prepared-byte-identity.mts` gives the same line for all 805 programs (753 compile, 51 refused, 1
  threw, on both), twelve probes compile to the same bytes, and `acorn.wasm` is the same (3,003,052 bytes, same
  SHA-256). The corpus and Acorn reach only part of the change: no corpus program spells `bind`, `Reflect`, `BigInt` or
  `Symbol`, and Acorn holds `BigInt` but spells `bind` only in a comment and never `Reflect`. So Acorn covers the
  `constructChain` site, and only the probes cover the bound-function test and the two other sites: `bound`, `boundHeld`
  and `boundNested` (bound, bound with `Symbol` held, bound of bound) and `reflect`, `reflectNT` and `reflectHeld`
  (`Reflect.construct` without and with a new target, and with `BigInt` held). The other six probes hold `BigInt`,
  `Symbol`, both or neither, have no source function, or construct `Object` through a value.

The changed class also holds programs with no source function that keep `BigInt` or `Symbol` as a value (the built-in
caller sets `objects.functions` there too). In them every `new` that takes the layout test ends in a `TypeError` or a
named abort, so its two extra entries cost nothing.

Census, one warm self-parse of Acorn 8.16.0, raw module (`census-helpers/census.sh`, Claude lane, 2026-12-15). Main had
moved to `d8b6649902` (10 commits past `8e6d1c1065`; one of them, #7999, changes three files in
`src/backend/wasmgc/program/`), so the base was measured again on `d8b6649902`; head is that commit plus this change
(`272b96dfc8`; the review fixes after it leave `acorn.wasm` byte-identical, see above). The census was not re-run on the
merges of main, `2964b7fc60` and `cc56c8b57b`.

| Per warm parse | `c44cbb9c41` | `8e6d1c1065` | base `d8b6649902` | head | head − base |
| --- | ---: | ---: | ---: | ---: | ---: |
| `js.object.has-source-closure-layout` | 41,132 | 0 | 0 | 41,132 | +41,132 |
| `NR:builtins:%BigInt%:getter` | 507 | 41,639 | 41,639 | 507 | −41,132 |
| `__js_strict_eq` | 577,197 | 618,329 | 333,318 | 292,186 | −41,132 |
| `__typeof_number` | 1,522,922 | 1,564,054 | 1,279,043 | 1,237,911 | −41,132 |
| `__typeof_boolean` | 1,317,759 | 1,358,891 | 1,073,880 | 1,032,748 | −41,132 |
| `__typeof_bigint` | 1,166,246 | 1,207,378 | 922,367 | 881,235 | −41,132 |
| `NR:builtins:match` | 819,419 | 777,869 | 777,869 | 819,001 | +41,132 |
| Function entries, total | 21,797,346 | 21,492,118 | 20,660,979 | 20,537,583 | −123,396 (−0.60 %) |
| Raw module bytes | 2,992,185 | 3,001,034 | 3,001,307 | 3,003,052 | +1,745 |

No other function's count changes. The layout test and the BigInt getter return to the `c44cbb9c41` column; the
strict-equality and kind-test counters drop by exactly 41,132 each from base (their absolute values are lower than
`c44cbb9c41` because of the commits in between, not this change). The saving is 123,396 entries, not the 164,528 the
plan expected: the layout test itself calls `NR:builtins:match` once (`hasSourceClosureLayout`), so a `new` costs two
entries on the new path against five on the old. The module grows 1,745 bytes, the layout branch at each `new` site.

Corpus: 23 of 23 exact ASTs and 2 of 2 public APIs on head and on base.

Tests: `tests/issue-8002-new-source-closure-first.test.ts`, 4 tests: node agreement for a program holding only `BigInt`
and one holding only `Symbol`; a counted run in which 200 `new` on a source constructor plus one on `BigInt` enter the
layout test 201 times and the BigInt getter at most twice (counted at run time, which is stronger than the plan's static
count); and, added in review, a program with source functions that holds neither built-in and spells neither `bind` nor
`Reflect.construct`, which must get no layout test. Without a held built-in, `new`'s IsConstructor chain adds none; a
bound function's target and `Reflect.construct`'s target would still take one. All 4 pass on Node 22 and Node 25.9.0 at
`454fb6f045` (`.tmp/t8002-r2-n22.out`, `.tmp/t8002-r2-n25.out`) and at `2964b7fc60`, the merge of main `32824118aa`
(`.tmp/r3-8078/t-n22.out`, `t-n25.out`; the same runs pass `tests/issue-7557-function-call.test.ts` 47/47,
`issue-7979-prepared-reflect` 8/8, `issue-8012-prepared-closure-origin` 3/3 and `issue-8013-prepared-construct-bindings`
3/3), and again at `cc56c8b57b`, the merge of main `e6d1a5850d` (`t2-n22.out`, `t2-n25.out`).
`tests/issue-7560-apply.test.ts` (15/16) and `issue-7560-bind.test.ts` (20/22) fail the same three cases at both merges
and on main without this change (`t7560-main.out` at `32824118aa`, `t2-7560-main.out` at `e6d1a5850d`): each expects a
run-time abort that main no longer emits. At the first merge, main's `dynamic-function-operations.ts` (the code without
this change) fails only the counted case, as no layout test is emitted, and the guard `thrown.length >= 0` fails only
the fourth (`.tmp/r3-8078/mut-main.out`, `mut-ge0.out`; in-memory variants from `vitest.mutant.config.mts`). The counted
case and the fourth share one compile helper (`emitted`).

Merged path: at `2964b7fc60` and on main `32824118aa`, nine probes (`.tmp/r3-8078/probe-merged.mts`) return node's
answer, among them `new` through a value in a program that holds `Uint8Array` and `BigInt` (#7978) and a constructor
saved in a global binding with `BigInt` held (#8013). Their bytes are equal where this change does nothing (both
built-ins held, neither held) and differ in the seven that hold exactly one, which gain the layout test
(`probe-merged-head.txt`, `probe-merged-main.txt`). Main `e6d1a5850d` and the merge `cc56c8b57b` print the same lines
(`probe-merged2-*.txt`).

JS environment: two small programs (`new` through a value with `BigInt` held; with `Symbol`, a bound function and an
arrow function) compiled with the default target give the same bytes on base `d8b6649902` and on `272b96dfc8` (219,521
and 232,420 bytes, equal SHA-256), and four more give the same SHA-256 on main `32824118aa` and the merge `2964b7fc60`
(`.tmp/r3-8078/variants-main.txt`, `variants-head.txt`), as do main `e6d1a5850d` and the merge `cc56c8b57b`
(`variants2-*.txt`).
