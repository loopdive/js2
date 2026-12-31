---
id: 9744
title: "Decide literal RegExp assertions before allocating a recursive VM frame"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: regexp
goal: performance
related: [9736, 1911]
---

# Decide literal RegExp assertions before allocating a recursive VM frame

On main 1e85c397b7a0b, instrumenting the O4 standalone marked 18.0.2
dynamic benchmark (seed 4381, 11 inputs) counted 2,225 recursive assertion
entries. 826 start with CHAR then MATCH, including 650 behind. Another
584 start with two CHAR instructions. A failed first CHAR decides even
a long assertion before its first possible capture write.

## Implementation Plan

Use one neutral VM implementation for Prepared WasmGC and linear memory.
In regexp-vm-arms.ts share program word reads between dispatch and
assertions. Reuse neighbourUnit for both sides of the cursor. Use the
assertion's own direction, the existing bounds checks and the subject slice offset.
Only decide a leading exact CHAR miss or a hit immediately followed by
MATCH. Keep the existing recursive path with private capture storage,
step accounting and atomicity for every undecided result. Preserve legacy
output. No duplicated interpreter or changes to the bytecode format.

Check positive, negative, forward, backward, nested and capturing cases
against Node on both targets and run focused Test262. Count recursive
entries and measure the full dynamic npm operation against main, Node
and the old direct path. Check complete HTML, not only its length.

## Results on 2026-12-26

The final O4 WasmGC probe counted 859 recursive entries instead of 2,225
with 1,960 outer attempts in both builds. The checksum was 826 in each
case. The timed binaries had no probes. All 11 complete HTML results
matched Node on each backend, and changing the seed matched 0/11.
74 tests passed in eight suites. The standalone IR Test262 run passed
179/179 selected RegExp cases with no skips, including lookBehind.

Warm microseconds per dynamic marked operation on Node 25.9.0 arm64,
32 paired samples of 660 operations, rotating order after four warmup
groups. Each operation includes building the input and reading the output
length. The old direct reference is WasmGC in both series.

| Backend | Main | New | V8 | Old direct | Paired time change | Faster pairs | Module growth |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 36.33 | 31.34 | 2.53 | 720.05 | -12.8% | 32/32 | 138 B |
| Linear | 39.47 | 35.67 | 2.54 | 784.95 | -10.6% | 31/32 | 276 B |

Paired change uses the median of within-pair ratios. The absolute columns
are independent medians. These are local results for one workload.
