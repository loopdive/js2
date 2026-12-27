---
id: 9747
title: "Share live method and context checks across a scanner region"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9731, 9743]
---

## Implementation Plan

Quantify the contribution of the inherited checks and context probes in
the fused scanner before changing the compiler. Compare the full warm
parse and inspect dynamic operations and native code. Reuse the existing
method region proof and the cursor checks. Only combine them where the
same receiver and unchanged data descriptors are proved. Preserve
invalidation on descriptor updates, method replacement and reentry.
Avoid a second dispatch implementation. Test the original fallback
order, ASTs, tokens, API and mutations for any production change.

## Recheck of the archived XZ result

The [December 21 YB and YF runs](../design/7682-prepared-optimization-roadmap.md#xxyd-and-yf-external-profile-refresh) measured XZ at 1.963 and 2.046 times V8, respectively.
The combined group median was 2.042. The archive does not support a
1.4 times V8 median for that full self-parse. The previous #9743 run
used Node 24, while YB and YF used Node 26.

Replayed the exact XZ binary, including a byte-identical control, on
the same ARM64 host as the two #9743 O3 website compiler builds.
Verified XZ, Acorn and input digests against the YF receipt. No engine
flags. Use the paired driver with optional module initialization and
the parseSource export for website builds, parseSelf for XZ. Supply
unchanged Acorn 8.16.0 after instantiation, outside the timed interval.
Check 422 statements on each invocation. Six fresh groups per version,
alternating Node order and lane order, 80 warmups and 48 rotating
blocks of two parses per lane. Times are medians of block means in ms.
Ratios are medians of within-group paired medians, with group range.

| Node | Build | Wall | Thread CPU | Wall / V8 | Group range |
| --- | --- | ---: | ---: | ---: | ---: |
| 26.15.1 | Stock V8 | 3.399 | 3.401 | 1 | |
| 26.15.1 | Archived XZ | 6.976 | 6.951 | 2.059 | 1.904–2.095 |
| 26.15.1 | Default O3 | 8.026 | 8.012 | 2.386 | 2.184–2.404 |
| 26.15.1 | Profiled O3 | 6.163 | 6.157 | 1.854 | 1.671–1.860 |
| 24.24.0 | Stock V8 | 3.440 | 3.445 | 1 | |
| 24.24.0 | Archived XZ | 8.646 | 8.619 | 2.499 | 2.464–2.566 |
| 24.24.0 | Default O3 | 8.416 | 8.410 | 2.438 | 2.409–2.487 |
| 24.24.0 | Profiled O3 | 7.982 | 7.979 | 2.325 | 2.277–2.355 |

The profiled build used the three switches from #9743 and external
esbuild and Axios training only. It saved 11.08% wall time and 10.89%
thread CPU against XZ on Node 26, and 7.62% and 7.65% on Node 24.
The XZ control offsets were +0.25% and +0.88% wall, respectively.
This compares complete builds, including differences in the driver,
optimization level and profiles. The profile remains opt-in. Track
Node 26 for continuity and Node 24 separately for compatibility.

### Isolating branch metadata

A second run changed just the first byte of the custom section name
`metadata.code.branch_hint` in copies. The code, offsets, section
lengths and names of functions were otherwise identical. Four groups
per version, 80 warmups and 40 rotating blocks. With the recognized
name, profiled O3 saved 18.53% wall and 18.82% thread CPU on Node 26.
On Node 24 the changes were +0.01% and −0.06%. For XZ the corresponding
wall savings were 15.64% and 0.10%. The local V8 options show branch
hinting enabled by default on 26 and disabled on 24. This explains
much of the difference. Other engine changes remain possible.

The separate profiled O3 corpus module, with 23 exact AST comparisons,
41,890 tokens and both APIs checked, measured 1.873 times V8 on Node 26
and 2.389 on Node 24. The smaller website driver does not export the
AST. These times exclude input transfer and are not published site rows.

The local scanner trial in the first run was 1.791 times V8 on Node 26
and 2.277 on Node 24 with profiling. This remains provisional. An
unprofiled Node 24 screen showed +0.8% wall against the default.
Neither the replay nor the metadata experiment validates that trial's
mutation and fallback semantics.

## Shared method checks

The original cursor helper proved the receiver and its parent, then
repeated a closure type, private tag and function-object check per
inherited method. Keep the receiver, shadowing and parent guards live.
Associate a bit per successful group with the existing checked view.
Publish only after every check succeeds. On a hit restore the final
descriptor and scratch value. A different view, a refill, slot writes,
closure bag changes and relevant descriptor mutations invalidate reuse.
Unknown descriptor aliases check the old value before writing. There
are no user calls inside a group. If projection cannot publish a view,
the original checks always run.

Diagnostic builds that dropped the bag check alone saved no measurable
time. Dropping all method checks saved 3.36% and dropping both method
and context checks saved 4.37% on Node 24. Neither diagnostic was
semantically complete. Neither is included. The context checks stay.

### Final comparison against the #9743 compiler

Same runtime input and paired procedure as above on Node 26.15.1.
Six groups with 88 warmups and 52 blocks of two invocations each.
Each profiled compiler trained its own build on esbuild and Axios.
One byte-identical copy of the profiled control ran in every group.

| Build | Wall ms | IQR ms | Thread CPU ms | Paired factor | Bytes |
| --- | ---: | --- | ---: | ---: | ---: |
| Stock V8 | 3.431 | 3.241–3.614 | 3.432 | 1 | |
| O3 | 7.742 | 7.552–7.900 | 7.731 | 2.301 | 1,602,536 |
| O3 shared | 7.632 | 7.489–7.850 | 7.625 | 2.244 | 1,602,857 |
| Profiled O3 | 6.044 | 5.905–6.181 | 6.035 | 1.811 | 1,813,449 |
| Profiled copy | 5.997 | 5.860–6.122 | 5.993 | 1.790 | 1,813,449 |
| Profiled shared | 5.880 | 5.724–6.035 | 5.865 | 1.741 | 1,813,988 |

Paired wall and thread CPU fell by 1.22% and 1.17% without profiles
(five wall wins), 2.57% and 2.76% with profiles (six wins), and 1.34%
and 1.60% against the duplicate (five wins). The copy offset was
−0.76% wall. The profiled result ranged from 1.657 to 1.782 times V8.
The preceding scanner trial used a longer bit test.

Separate instruction counts without offset-sensitive hints fell from
166,733,312 to 164,832,792 with profiles. In nextToken three method
type probes each ran once instead of 41,889 times. The two common
closure checks each fell from 181,883 to 56,219. The warm ARM64
TurboFan body grew from 9,176 to 9,552 instruction bytes with profiles
and 9,976 to 10,024 without them. The profiled body still had 94
static branch-and-link sites. The saving comes with code growth.

Before and after profiled O3 the separate corpus matched 23 ASTs,
41,890 tokens including EOF, two APIs and three input changes. The
mutation driver with the transferred profile (223 matching hints)
passed 522/522 both ways. The four observePrototype cases are included
in this count. This corrects the earlier description of the same suite
in #9743. The scanner regression test counts actual reuse and checks
reassignment, deletion, shadowing, getters and function relinking.

The six focused suites passed 16/20 here and 15/19 on the unchanged
parent. The same four pre-existing instrumentation assertions failed
in both runs (cursor guard proofs, ASCII token region, bound stores and
nested receiver fields). No local full Test262 run.
