---
id: 10692
title: "Programs that reach every built-in compile in minutes: one chain per question, and an audit that ends"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9067, 9765, 10060, 10215, 10600]
---

# #10692 Programs that reach every built-in compile in minutes

## Problem

The npm page of 2026-12-31 (`benchmarks/results/npm-compat.json`, 06:22 UTC) counts 30 failing tests of axios and jest
that are right but not measured: their three files do not compile within 240 s. Axios's `fromDataURI.test.js` took 73 s
on 2026-12-27 (#10060).

| File | Compile on main c3ff185da4 |
| --- | --- |
| axios `fromDataURI.test.js` (12 tests) | over 240 s; 499 s with the first of the changes below |
| jest `formatTestNameByPattern.test.ts` (11 tests) | over 240 s |
| jest `expectationResultFactory.test.ts` (7 tests) | over 240 s |

CPU profiles show the object flow (`src/ir/analysis/object-flow/`) for most of it:

1. `AbstractObject.chain`: once a file may make any object the prototype of any other, all built-ins are above each
   other. Each access walked these 160 objects and all links between them again, 70,000 times in the first 97 s.
2. The audit of `objectStaticUse`, which asks whether the program can change a built-in: it found the answer within a
   second and went on for 76 s, twice.

## Implementation Plan

- `Answer` in `facts.ts` keeps what follows from facts until one of them can have changed, for one reader. `chain()`
  keeps its set in one. The order stays: callers take the first object of the chain that has a member.
- What defines a property runs no setter, so `store` takes no `run` there and does not look for one. That replaces four
  copies of `() => NONE`.
- `Audit` takes the kinds of findings that answer its caller. The first one ends the analysis through its `CallLimit`,
  which already means "no answer". `objectStaticUse` then needs no look at the findings. `IsUseful`, which ends other
  analyses, is asked after a round: tried first, it saved nothing, as all 76 s are the first round.
- The suites of axios and jest share the choice of files by an environment variable (`filteredUpstreamPaths`);
  `DOGFOOD_JEST_FILTER` is new.

Acceptance: the 30 tests pass within the limit, the bytes of every program stay, and no unit repeats another
(quality).

## Result (4-core cloud container, Node 24, `upstream-suite-compile-worker.mjs`)

| File | Compile | Tests |
| --- | --- | --- |
| axios `fromDataURI.test.js` | 134 s | 12 of 12 |
| jest `formatTestNameByPattern.test.ts` | 92 s | 11 of 11 |
| jest `expectationResultFactory.test.ts` | 106 s (260 s without the end of the audit) | 7 of 7 |

The three ran at the same time. A program of four lines that uses `Buffer` takes 91 s in place of 145 s, start of the compiler included, and has
the same bytes. The 805 programs of `scripts/prepared-byte-identity.mts` have the same bytes.

Tried without gain: a list of the names that any setter has, to skip the search. With an unknown key every built-in has one.

Left: axios's `platform.test.js` (2 tests) needs its build for Node, whose `form-data` loads `http`.
