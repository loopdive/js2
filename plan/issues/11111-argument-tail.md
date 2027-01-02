---
id: 11111
title: Keep only the requested argument range on entry
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: performance
area: ir
goal: performance
related: [8383, 9364, 11105]
assignee: ttraenkler/codex-astra-argument-tail
---

## Requirements

A function that only needs the rest of the arguments need not build
a list of all the named parameters. In a separate instrumented pass
of a formatter, three wrappers forwarded a list 2,109,114 times.
Only 5,440 calls supplied more than the first rest value. Preserve
the full count, missing arguments, explicitly supplied undefined,
nested calls and independent copies of observable arrays.

## Implementation Plan

Use one range operation for entryArguments in arguments-object.ts.
Keep the complete vector if an arguments object has taken it. Reuse
the existing count and extras and the vector helper's bounded length.
Only join the new head with extras when there are extras. Keep the
copying contract of the general join operation. Check whether the
private vector can use its fixed storage directly in
closure-invocation-bodies.ts, with its logical length separate from
capacity. Avoid growing either compiler layer or adding new intrinsics.

Compare both memory models with direct execution. Check generated
calls, including nonempty fixed prefixes and a shared arguments frame.
Compare the complete formatter on three outputs from one preparation
per revision, checking both answers in each fresh process. Include
independent controls for ordinary argument use.

## Verification

The entry now takes only the requested range. A shared frame
still retains all supplied values, including explicit undefined.
The full count remains independent of the range.
Keep the existing exact-length storage. A separate experiment retaining
the fixed array reduced allocations but caused two large collections
to switch to in-place compaction on a second formatter pass. Its
median paired time with linear memory rose 2.04%. That change was
dropped. The allocator and collection policy are unchanged.

The nine forwarding tests passed, including generated calls and
agreement for both memory models. Of 101 checks across 13 files,
99 passed. The two unused-function cases in the computed argument
suite for 7717 also failed on unmodified 30ee020183. Their generated
modules were identical with and without this change. The type check
passed.

We timed the full formatter before and after the range change on
30ee020183, without training or instrumentation, on arm64. Each build
produced three outputs from the same preparation. Each of 16 rounds
used fresh processes in rotating and reversed order. All 256 answers
matched. Each row gives the median paired change for native, linear
and GC in order. Parentheses give the number of lower values.

| Metric | Changes |
| --- | --- |
| First pass excluding startup | -6.98% (16/16), -4.84% (16/16), -0.91% (12/16) |
| Second pass | -2.85% (15/16), -2.22% (16/16), -2.46% (14/16) |
| Process CPU time | -5.31% (16/16), -2.25% (16/16), -1.51% (12/16) |
| Peak resident memory | -10.45% (16/16), -2.25% (16/16), -0.33% (10/16) |

Seven further cases ran twice in each of 128 fresh processes.
All answers matched.
