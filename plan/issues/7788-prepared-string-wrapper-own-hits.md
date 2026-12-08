---
id: 7788
title: "Read a verified own data descriptor on a String wrapper"
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: ir-full-coverage
related: [7725, 7740]
---

# Read a verified own data descriptor on a String wrapper

## Implementation Plan

1. Count String-wrapper allocations, identify the lookup base and receiver, and record the property keys during Acorn's self-parse.
2. In `src/runtime/wasmgc/values/hinted-data-get.ts`, check the wrapper's current table for an exact live own data descriptor. Preserve the ordinary lookup for accessors, misses and virtual String indices. Keep the receiver passed to getters.
3. Exercise writes, accessor replacement and deletion, along with primitive and wrapper lengths in `tests/issue-7725-hinted-own-data-get.test.ts`. Check virtual indices and descriptor precedence in `tests/issue-3518-string-exotic-own-descriptors.test.ts`.
4. Compare the same 23 Acorn ASTs, raw and optimized module sizes, and warm times in both launch orders. Verify the JS-host and direct-compiler outputs separately.

## Observations

In the signed Acorn integration control `cf94f9415763`, all 190,030 warm wrapper-path reads started at the same live `%String.prototype%` singleton. All receivers were primitive strings. The sole String-wrapper allocation site ran once at initialization and zero times during each measured parse. The five property names accounted for 157,040 `charCodeAt`, 30,728 `slice`, 1,719 `replace`, 302 `charAt` and 241 `indexOf` reads.

String exotic own-property lookup checks its ordinary descriptors before synthesizing a virtual one. A positively identified, live data entry in the current table supplies the same result. Exact hits now answer 189,937 of those reads. The other 93 still reach the original lookup. Inherited hint hits stayed at 659,951.

## Acorn timing and module size

Both compilers used Acorn 8.16.0 and Node 25.9.0. The signed integration candidate was `bdb8358646ea`. The table shows warm wall-time medians in milliseconds and the paired median change with a 95% block-bootstrap interval. Each block contained two parses per variant. The first series used 20 warmups and the repeat used 24.

| Blocks per order | Order | Control | Candidate | Paired change (95% interval) |
| --- | --- | ---: | ---: | --- |
| 48 | Forward | 107.71 | 106.58 | −0.86% [−1.63%, −0.27%] |
| 48 | Reverse | 109.35 | 108.53 | −0.40% [−1.04%, +0.37%] |
| 80 | Forward | 111.00 | 110.22 | −1.24% [−1.68%, −0.54%] |
| 80 | Reverse | 112.31 | 110.97 | −1.08% [−1.80%, −0.23%] |

The first reverse interval includes zero. Both raw modules measured 4,671,760 bytes, both O4 modules 4,587,107 bytes. Only the two generated Get bodies differed. Both builds matched all 23 ASTs before and after O4, imported nothing and reported zero abort bodies at compilation. The 42 byte comparisons covered 14 inputs on each of JS-host default, JS-host forced direct and standalone forced direct.

The integrated four-suite run completed with 213 passes, five skips and one failure. In the unchanged baseline and the candidate, `tests/issue-3518-string-exotic-own-descriptors.test.ts` line 202 expects rejection after appending a nop to a completed fixture body. That assertion failed identically on both. All 145 other cases in the same suite passed on the candidate.


## Original project branch

The production patch applies byte for byte to `d0ef75017d3b`, the shared parent for this change and the sibling parent-table hash probe. The wrapper guard moves only for a confirmed own data hit. The parent's miss proof still rejects a String wrapper. The sibling change probes a parent table after proving absence on the receiver; each PR can be evaluated against the common parent.

On that parent the compiler reports the named boundary `member read '1' of a string needs its own length and index properties` for the integrated test's extra `s[1]` expression. The original-branch test exercises mutation, accessor identity, deletion and both lengths. The String exotic kernel tests cover stored and virtual indices, and the full integration witness also executes `s[1]`.


## Tests

- `tests/issue-7725-hinted-own-data-get.test.ts`
- `tests/issue-3518-native-builtin-functions.test.ts`
- `tests/issue-3518-string-exotic-own-descriptors.test.ts`

The first two files passed all 45 tests on the original project branch. The kernel fixture's independent baseline failure is recorded above.
