---
id: 9784
title: "Use the final descriptor layout for profiled literal tables"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: bugfix
area: ir
goal: performance
related: [9732, 7682]
---

## Implementation Plan

A prepared build with guarded call heat can add a live key to property
descriptors before literal tables emit new descriptors. Reproduce the
validation failure with the colliding keys in issue-9732-literal-tables.test.ts.
In internal-gc-carriers.ts and fused-property-read.ts, run singleton reads
and populateLiteralTables before liveDataKeys rewrites constructors.
Use one order for training fingerprints and delivered modules. Check
validation, actual use of both transformations, Node agreement and the
unprofiled path. Inspect the full parser as a separate end-to-end check.

## Results

The literal producer used to emit six operands for a descriptor that
had already grown a seventh field. V8 rejected struct.new in make.
Populate the literals after the last source-level read match and before
the one live-key rewrite. Both early exits and fused reads now share
profile handling. One finalization path handles the training fingerprint
and the emitted module, including the truthiness transformation.

The new test reproduces invalid-module before the fix. It exercises
collision handling, a computed overwrite, an inherited setter, deletion
and recreation, checks the literal table and actual descriptor creator,
compares the training fingerprint with the plain binary and checks
execution against Node. Typecheck passed. Of 40 tests in seven suites,
39 passed. The small-prototype control in issue 7981 expects a layout
binder which is absent on the original baseline too. No check was relaxed.

## Separate profile experiment

On the parent including PR 9544 the ordinary standalone build is byte
identical before and after the fix (1,710,241 bytes). The following
comparison adds a guarded call profile through a local driver. Both
builds use O3 and external branch profiles. Esbuild and Axios supplied
the training inputs. The pinned Acorn 8.16.0 text was loaded at runtime
for evaluation only. The compiler does not enable this profile by default.

On ARM64 Node 26.15.1, eight alternating groups used two copies per build,
one Stock V8 process, 84 warmups and 45 rotated blocks of two full parses
per process. Average the two copies per block and take the median of
the paired group medians. Wall time fell from 6.323 to 6.146 ms versus
3.592 ms in JS, thread CPU from 6.305 to 6.123 ms versus 3.583 ms.
The paired reduction was 2.76% elapsed (1.08 to 3.73% across groups) and
2.79% thread CPU. Median copy differences were 0.41% and 0.30%. The
paired elapsed ratio to JS moved from 1.740 to 1.696. This measures
the combined profile effect. It cannot isolate the cost of the fix.

The profiled O3 binary grew from 1,691,281 to 1,700,782 bytes.
Separate instrumentation counted 165,299,345 then 163,049,817 operations,
1,106,542 then 950,887 direct calls and 22,754 indirect calls in both.
Calls to the nextToken entry fell from 41,891 to one, while 59,183
calls to the general read helper remained. Warm TurboFan instructions
for next grew from 4,660 to 17,912 bytes. The separate nextToken entry
previously used 9,552 bytes. The remaining reads merit investigation
before increasing the inlining budget.

The corpus driver with live keys active matched 23 ASTs, all 41,890
tokens including EOF and two API cases before optimization and in both
O3 configurations. The separate mutation driver matched JS on all 522
cases before and after profiled O3 with the direct reader.
