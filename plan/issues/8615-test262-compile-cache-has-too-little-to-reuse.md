---
id: 8615
title: "Test262: reusing compiled harness parts saves at most 8 % of the compile"
status: wont-fix
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: hard
reasoning_effort: high
task_type: research
area: testing
goal: ci-hardening
related: [8374, 8539, 8614]
---

# #8615: Test262: reusing compiled harness parts saves at most 8 % of the compile

## Question

Every Test262 file is compiled together with the same harness files. How much of the compile could be kept from file to
file, in memory or on disk? The trial stops if it is below 20 % of the compile CPU.

## Answer

At most 6.8 % (ES5) or 7.6 % (ES2026), so it stops here. No cache is built.

The harness and the test are one script. Every step after the front end reads facts of the whole program (which harness
functions the test uses, module-init order, dynamic value contracts, the runtime manifest), so its result changes with
the test. Parsing is the last step that does not depend on the test.

## Measurement

2026-12-22, main 7220feeb, Node 25.9, 4 cores, four processes at once, one measured compile per file after five
warm-up compiles. The timers cost nothing measurable (five files: median 17.0 s CPU with them, 17.3 s without).

Sample, fixed before the first run: every 40th ES5 file sorted by path (`scripts/test262-current-edition.json`, 225 of
8,987) with their strict reruns, 255 compiles; and 20 evenly spaced ES2026 files outside Temporal.

| Step (share of wall time)                  | ES5    | ES2026 | Could be reused                              |
| ------------------------------------------ | ------ | ------ | -------------------------------------------- |
| parse                                      | 0.7 %  | 0.9 %  | yes, the harness part                        |
| bind and type check                        | 3.1 %  | 3.2 %  | in theory; the checker sees one file         |
| early errors                               | 1.0 %  | 1.2 %  | in theory, the harness part                  |
| dead bindings                              | 0.3 %  | 0.2 %  | no, asks what the test uses                  |
| selection and program facts                | 1.4 %  | 1.3 %  | no, whole program                            |
| IR build: harness functions, helpers       | 2.0 %  | 2.3 %  | in theory; depends on whole-program facts    |
| IR build: module init, with the test code  | 2.1 %  | 2.6 %  | no                                           |
| passes and legalization                    | 11.6 % | 12.7 % | no                                           |
| planning                                   | 14.6 % | 15.6 % | no                                           |
| module emission                            | 21.0 % | 19.4 % | no                                           |
| presentation, finalize, binary encoding    | 15.8 % | 13.4 % | no                                           |
| freeze and compare                         | 16.3 % | 16.7 % | no                                           |
| validation                                 | 9.2 %  | 9.4 %  | no                                           |
| rest                                       | 1.0 %  | 1.1 %  | no                                           |

The bound adds every row marked "yes" or "in theory" in full, including the test's own share of it.

Freezing, comparing and validating the compiler's own data is 26 % of the compile. Making that cheaper needs no cache
and gains more than one could.

## Where the time of a CI shard goes

- **Fixed cost of the job:** 49 s of 260 s (median of 40 shards, merge-queue run 51184532238): checkout, Node, install,
  bundle.
- **Warm-up of the four compiler workers:** about 18 % of their time. The ES5 sample, which is about one shard, was
  compiled twice in the same four processes (a local reproduction, not a CI log): 855 s summed over the workers the
  first time, 698 s the second. That is 34 to 49 s per worker, about half of it in its first 20 files. Loading the
  compiler is only 2.5 to 2.9 s of that per worker, on top; the rest is V8 optimising the code while it runs, which a
  compile cache on disk does not keep.
- **Replaced workers:** a worker is replaced after 500 compiles, which a shard's 56 files per worker never reach, or
  after an error that leaves it unusable. How often the second happens in CI is not measured: the shard's result files
  could not be downloaded from the measuring session.

Both costs are paid once per shard, so fewer and larger shards would use less CPU in total but take longer.

## Implementation Plan

None: the trial ends at the upper bound.
