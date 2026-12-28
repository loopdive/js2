---
id: 10399
title: "Use the guarded global flag in RegExp.prototype[@@match]"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
feasibility: hard
reasoning_effort: max
task_type: performance
area: compiler
language_feature: regexp
goal: npm-library-support
sprint: current
---

# #10399 — Use the guarded global flag in RegExp.prototype[@@match]

## Reproduction

At `fd71c6b87`, Prepared `matchOrSearch` always gets and converts `flags` and searches for `g` in @@match.
The standalone dynamic `glob-parent` 7.0.0 workload passes all three Node comparisons. Eleven inputs from seed
4381 sum to 49 and enter `match`, the flags getter, string-index-of and RegExp exec 74 times each.

## Implementation Plan

1. After converting the subject, require the RegExp brand and original immediate prototype before
   consulting `js.object.regexp-global`. Use the realm's
   `js.object.own-regexp-method` probe for the brand and prototype so even foreign prototypes are checked
   when no local subclass or prototype write is known. It also checks the prototype's guard mark and
   that only the non-configurable own `lastIndex` exists.
   The brand check excludes %RegExp.prototype% itself, which can also answer zero, and unbranded heirs.
2. Skip the flags string only on a zero answer. Keep the existing flags read, conversion and search for
   any uncertain receiver. Carry the original flags string into the global loop for Unicode advancement. Join
   both non-global cases at one RegExpExec so reads of `exec`, conversions of `lastIndex`, errors and changes
   from `compile` keep their order. Leave search and the other symbol methods alone.
3. Exercise both entry points against Node in `tests/issue-10399-regexp-match-flags.test.ts`. Check getters,
   custom exec, prototype and subclass changes, unbranded receivers, sticky and global matches and effects
   during argument or index conversion. Preserve all implicit flag getter reads covered by PR #10170.
4. Repeat the same standalone dynamic benchmark with debug names. Check entry counts on instrumented copies
   and compare uninstrumented medians, checksums and module sizes separately.
5. After review, move the flags decision and its null sentinel from `src/ir/program/dynamic-regexp-test.ts` to
   `src/ir/program/regexp-global-match.ts`, beside the loop consuming the string. Reuse the IR constant and
   comparison builders. Check the emitted binary against the measured candidate. Count both paths in a program
   that only uses string `match`, so a separate reference to `Symbol.match` cannot change which code is reached.
6. Measure global matches and misses separately. The reviewed candidate made a global miss 2.80% slower
   over 96 paired groups. Check whether a positive global answer can call the pristine flags getter directly
   and retain its exact string for Unicode advancement. An unknown answer must still do the observable read,
   conversion and search, including on an unbranded, derived or modified receiver.

7. Preserve the detached method program in `tests/issue-7920-prepared-string-match.test.ts`.
   Check its unmodified execution first. Compare its result with Node and make an intentionally
   wrong expectation fail now that a program without an explicit RegExp can execute this match.

## Implementation notes

`globalMatchFlags` returns the string only when it contains `g`. The conversion always yields a string or throws,
so a null reference can join the two paths that need just one RegExpExec. The caller emits the single execution
and global loop once each. The proof never spans user code. The argument can change the RegExp before the probe.
The later `lastIndex` conversion can change the matcher after @@match has selected single execution.

The probe uses #9204's `ownProtocol` in the realm, which also refuses an incompletely initialized realm and
identity-only objects. The prototype guard covers `flags` and every getter in `RE_FLAGS` through the catalog's
`REGEXP_ACCESSORS`. The realm seeds the guard after initialization and `beforeEffectiveWrite` clears it on a
change. On an exact global answer of one, @@match can call the realm's original flags getter, keep its string
and skip searching for `g`. A miss takes the entire original path, including every read that a subclass or own
getter can observe. No method or index is cached across a getter.

I also measured #9204's stricter `js.object.regexp-start` probe followed by direct realm exec when it proved
an inert small integer index. It added 356 bytes at O4 and could not skip the flags read for an object-valued
index. The method probe covers those indices and keeps all execution in the existing RegExpExec.

The refactor moved both flag branches behind `regexpMatchResult`, shared a null result arm and replaced
hand-written IR in `flagsAnswer` with `i32Const` and `booleanOf`. Before changing the global case, the refactor
produced the exact `ec982a57ed18` O4 module again (`cmp` and SHA-256).

## Measurements

### RegExp controls

Four processes each ran 24 groups in alternating ABBA and BAAB order. Each group measured 32 batches
of 128 operations per module. Each loop reused its RegExp. The harness checked every sum against Node. Both
variants were measured against the unchanged O4 baseline in separate series. The percentages below are
median paired differences. The last column counts groups faster than the baseline for the final variant.

| Expression | First variant | Guarded getter | Faster groups |
| --- | ---: | ---: | ---: |
| `"aba".match(/a/)` | −43.25% | −43.50% | 96/96 |
| `"aba".match(/a/g)` | +1.09% | −12.38% | 84/96 |
| `"aba".match(/z/g)` | +2.80% | −25.61% | 93/96 |
| `"😀".match(/(?:)/gu)` | +1.12% | −11.64% | 90/96 |

The four-loop O4 module with debug names grew from 60,819 to 61,456 bytes. These small loops isolate the
cost of @@match. They do not predict the magnitude of the change in a package.

### glob-parent

On Node 25.9.0 arm64, use `scripts/generate-npm-compat-report.mjs` with `--only glob-parent --perf-only
--lane standalone-dynamic --preserve-debug-names --no-write` and a separate inspected binary and partial
report for each build. All O4 builds agreed with Node for seeds 0, 1 and 2 (outputs 3, 9 and 1) and on the checksums
at seed 4381 (49 for 11 operations, 4,845 for 1,117).

| Metric | Baseline | First variant | Guarded getter |
| --- | ---: | ---: | ---: |
| SHA-256 prefix | f2fa1ef8f263 | ec982a57ed18 | 00057c27d8a7 |
| Raw bytes | 4,348,016 | 4,348,063 | 4,348,056 |
| O4 bytes with debug names | 4,062,895 | 4,062,977 | 4,063,001 |
| Match / exec entries per 11 | 74 / 74 | 74 / 74 | 74 / 74 |
| Flags getter / string-index-of entries per 11 | 74 / 74 | 0 / 0 | 0 / 0 |
| Own method probe / global probe entries per 11 | 0 / 317 | 74 / 391 | 74 / 391 |
| Ordinary own-property searches per 11 | 1,383 | 1,235 | 1,235 |

Entry counts use instrumented copies. The following times use the unmodified binaries. Six fresh processes
alternated two builds in ABBA and BAAB order. Each of the 144 groups collected 64 batches of 11 per build.
For the first variant the median of group medians was 19.38 µs per operation before, 19.00 µs after and
3.17 µs on Node. The paired median was −2.04% with 117 of 144 groups faster.

For the final guarded getter the same protocol gave 55.95 µs before, 54.72 µs after and 7.72 µs on Node.
The paired median was −2.89% with 88 of 144 groups faster. A separate 32-group comparison with 1,117
operations per batch gave 78.45 µs before, 73.02 µs after and 7.91 µs on Node. Its median paired difference
was +0.95% with 15 of 32 groups faster. The ratio of separate medians can differ from the median of the
within-group ratios. The counts show less work, but the package timings do not establish a general speedup.

Longer batches and different mixes gave different results under shared load. In 96 groups of 1,117 operations
with the direct-index variant and two identical baseline instances, the first variant's paired median was −0.19%
against the geometric mean of the baseline pair. In the same four-way setup with short batches it was +2.54%.
Duplicating the first variant instead reversed the sign (−13.36%) as the Node median rose from 3.27 to 7.61 µs.
Neither run isolates the effect of duplication from machine load.

### Interaction with single-unit search

The [typed search](https://github.com/loopdive/js2/pull/10188) on the same base produced
`78435636464e`. Loading the two changed RegExp sources on top produced `55da85d1452b`.
All four uninstrumented O4 modules had no imports and agreed with Node on all three cases and
both checksums. Four fresh processes each measured all 24 permutations of the four builds. Each
group ran Node, the permutation, its reverse and Node again, at 1,117 operations per batch.

The median of the paired thread CPU deltas from baseline was −1.25% for unit search, −2.61% for
the final flags guard and −1.46% for both. The middle interval between the 38th and 59th ordered
joint deltas was [−5.40%, +2.28%] for CPU and [−5.88%, +6.87%] for wall time. The median wall
delta was +1.13%. The combined result under shared load remains inconclusive.

## Verification

All four final #10399 tests passed, including correct and deliberately wrong answers against Node on
WasmGC and Linear. The two count tests use unoptimized standalone modules. The first two exports share
a program with no reference to `Symbol.match`. The last two call it directly.

| Export | Method probe | Global probe | Flags getter | String search | RegExp exec |
| --- | ---: | ---: | ---: | ---: | ---: |
| Non-global | 1 | 1 | 0 | 0 | 1 |
| Unicode global, two empty matches | 1 | 1 | 1 | 2 | 3 |
| Own getter hides global | 1 | 0 | 1 | 1 | 1 |
| `lastIndex.valueOf` changes the matcher | 1 | 1 | 0 | 0 | 1 |

The first candidate also passed all eight #8389 cases. Two of the 32 tests in the original run across
#10399, #8389, #7920 and #9992 failed identically on the original code.

- The #9992 subclass getter traps. Loading the four object-flow files of PR #10170 in an isolated run
  passed that case and the three initial #10399 tests.
- The final #7920 test originally expected an abort. The original and changed compiler both accept Node's
  answer `"a"` and throw on a deliberate mismatch `"a!"`. The revised test runs the unmodified source
  first, then checks both expectations. It passes in isolation on this branch.

All 33 tests across those four suites passed with the final code and the four object-flow files of
[the implicit getter fix](https://github.com/loopdive/js2/pull/10170) loaded at `2e80055431d8`.
All four workers reported loading each file. That fix remains separate. Independent review confirmed
that a successful guard covers the flags getter and its eight components, that control cannot reach
user code between the probe and direct call, and that misses keep the original observable operations.
