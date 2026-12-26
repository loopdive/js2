---
id: 9779
title: "Keep guarded source entries on shared method calls"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 7791, 9600]
---

## Implementation Plan

A frequently used name can select a shared built-in call even when the
source defines a method of the same name. Preserve the source candidate
and argument count in dynamic-prototype-methods.ts and resolved-call.ts.
Keep the evaluated receiver, callee and arguments. Use the existing
guarded-prototype-methods.ts tag test and route a miss to the exact shared
function. Distinguish wrappers by fallback target and representation.

Use one signature check for shared and ordinary calls and one path for
lowering call metadata. Avoid another walk, a second dispatch chain or a
list of source method names. Test the generated entry, replacements and
observable evaluation order. Compare a warm runtime-input parse against
the parent with matched V8 controls, exact ASTs, tokens and mutations.

## Results

The shared helper remains the fallback after the existing closure tag
test. Its identity distinguishes wrappers of the same arity. The two
builders now return their exact IR call type. Lowering computes intrinsic
arity once and preserves the argument count of a shared fallback in the
same metadata emission. No additional pass or general Get/Set change.

On 2026-12-26 the standalone Prepared benchmark at 2263f9e7c2 used
unmodified Acorn 8.16.0 loaded at runtime, Node 26.15.1 on ARM64 and
O3 with external esbuild and Axios branch profiles. Eight alternating
groups used two identical copies of each build and one Stock V8 process,
84 warmups each, then 45 blocks of two full parses per process. For
each block average the two copies per build, take the median ratio per
group and report the median across groups. Timing excluded probes.

- Median elapsed 6.346 to 6.205 ms against 3.593 ms JS. Paired time
  fell 2.00% (0.63 to 3.77% across groups), thread CPU 2.10%
  (6.338 to 6.194 ms). Copy differences were +0.10% and -0.17%.
  Paired time relative to JS fell from 1.781 to 1.730.
- Raw module 1,741,861 to 1,742,460 bytes, O3 1,539,832 to 1,540,138,
  externally profiled O3 1,717,945 to 1,715,999.
- Separately instrumented profiled output executed 167,526,925 then
  164,981,128 operations. Typed indirect calls including tail calls
  fell from 64,644 to 22,754, direct calls rose from 1,069,513 to
  1,090,451. Reference tests fell by 230,214 and casts by 209,450.
  The warm TurboFan instruction size of the active next entry dropped
  from 5,080 to 4,660 bytes. The general property helpers did not change.
- The corpus matched all 23 ASTs, 41,890 tokens including EOF and two API
  cases before optimization and in both optimized configurations.
  522 mutation cases agreed with JS before and after profiled O3.

The new slice test detects the missing entry on the original baseline
and checks both normal execution and forced misses. A second test
distinguishes two zero-argument miss paths to the same guarded target.
The existing unknownProducer expectation in the receiver arguments
suite failed identically on the original parent and the working branch.
