---
id: 10300
title: "Measure the cost of each Acorn profile stage on the npm driver"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: testing
area: compiler
goal: performance
related: [7682, 10290, 10291]
---

## Problem

The published Acorn workload loads its input at runtime and runs an ES2022
module through the npm benchmark export. The paired dogfood tool expects
parseSelf and ES2025. Using separate timers or dropping the static branch
hints from the baseline can hide the cost of profiling.

## Implementation Plan

Build the static control and profile stages in tests/dogfood/acorn-npm-profile.mjs.
Reuse the npm driver, O4 budget, pinned training inputs and existing profile
collectors. Keep the Acorn self-parse out of training. Check a replacement
input before timing. Teach acorn-prepared-paired.mjs to measure that driver
with matching JS options and a balanced schedule. Preserve the existing
parseSelf mode.

Verify the static and fully profiled artifacts against independent builds.
Check intermediate outputs and guard against missing profiles, mismatched
exports and timing an instrumented module. Compare elapsed and thread CPU
times on the same host and distinguish module bytes from instruction counts.

## Reproduction

Run from the root of a checkout with the locked dependencies installed.
Use a fresh output directory for each build. Start Node without tuning flags.

```sh
out=$(mktemp -d)
node --import tsx tests/dogfood/acorn-npm-profile.mjs "$out/stages"
node tests/dogfood/acorn-prepared-paired.mjs --npm "$out/group.json" forward \
  v8=tests/dogfood/.acorn/package/dist/acorn.mjs \
  static="$out/stages/static.wasm" typed="$out/stages/typed.wasm"
```

The runner accepts further named lanes, including a second copy of the
same binary. Repeat in new processes with rotated lane lists and alternating
forward and reverse order. For each block, average both calls and both
copies of each variant. Take the median of paired block ratios within
each group and the median of those ratios across groups. Keep discarded
blocks out of the estimate. Use the separate corpus build for exact
AST and token checks. The timed npm export verifies statement counts only.

## Results

The local experiment used Node 26.15.1 on Apple M5 Max, Acorn 8.16.0 and
16 groups with two independent processes per variant. Each process warmed
up for 72 parses. Each group discarded 32 blocks and measured 32 blocks.
The inputs for training were esbuild and Axios. Both profiles derive
from Wasm instrumentation. Each stage retrains downstream choices.

| Stage | Module bytes | Code bytes | Paired time vs V8 | Change vs preceding stage |
| --- | ---: | ---: | ---: | ---: |
| static | 1,158,840 | 688,740 | 1.735× | — |
| truth | 1,165,053 | 694,092 | 1.697× | −1.22% |
| edges | 1,177,031 | 694,092 | 1.488× | −12.53% |
| outlined | 1,178,161 | 681,047 | 1.465× | −1.99% |
| hot | 1,290,659 | 785,654 | 1.346× | −6.54% |
| typed | 1,292,486 | 787,059 | 1.302× | −3.08% |

The independent wasm-only control omitted the truthiness profile. It
measured 1.337× V8 and used 1,296,061 bytes including 790,473 code bytes.
The fully trained module reduced paired time by 23.74% and thread CPU by
23.61% against static. The respective median absolute deviations were
0.71 and 0.67 percentage points. All 16 groups favored the trained build.

The standard sections of truth and edges were byte-identical. Branch
metadata changed and edges also carried names. The hot step removed
1,591,577 direct calls per parse while increasing code size by 104,607
bytes. Dynamic counts came from a separate instrumented run.

The two runs of this builder reproduced all seven experimental binaries
byte for byte. A separate smoke run verified the npm CLI and the matching
discarded and measured orders. The timing table describes the original
experiment. The website continues to use its own calibrated protocol.
