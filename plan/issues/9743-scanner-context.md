---
id: 9743
title: "Train combined Wasm profiles on the standalone Prepared parser"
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
related: [7682, 9731]
---

## Implementation Plan

Trace receiver reads through the scanner and its callers. Keep the dense
tail guards, descriptor checks and fallback order. If V8 already inlines
these calls, test whole-program inlining together with typed branches and
cold outlining. Train on esbuild and Axios only. The existing external
trainer and the Prepared benchmark must use one instrumentation path with
the same physical function indices. Keep the normal build unchanged.

## Findings

Moving the scanner's one-field threshold in isolation emitted identical
Wasm. Combining a specialized array-tail reader with more method wrappers
removed 341,900 of 2,652,099 dynamic Wasm entries in an earlier build.
The paired wall time rose 0.63%. The baseline TurboFan trace already
embedded curContext into nextToken. The expanded version exceeded the
inlining budget. Neither trial ships.

The external trainer previously required manual initialization and the
corpus entry point. The website program uses a start function and
parseSource. In addition, filtering out unreachable bodies left 1,246
bodies for 1,288 declarations in the first attempted training module.
Keep all slots through inspection, instrumentation and rewriting. Omit
only unnamed padding when producing samples. A named trap can be a real
callee. Collect startup and warm counters in a shared helper, after
checking which initialization mode the training module requires.

## Reproduction

Use the same acornProgram and compilePreparedBenchmark as
scripts/generate-acorn-benchmark.mjs with the pinned Acorn 8.16.0 module.
Compile with target standalone and optimizeLevel 3. Add preserveNames
for the training build and write its binary to training.wasm. Run

```sh
node --import tsx tests/dogfood/wasmgc-cold-if.ts --external-branch-profile training.wasm profile.json --inline-hot --typed-branches --outline-cold
```

Recompile the same program with the parsed JSON as wasmBranchProfile.
Omit all three switches for hints alone or keep only --outline-cold.
The profile selects candidates. The existing rewriters check the current
code. The Acorn source used as parser input is supplied at runtime and
kept out of both training runs. No change to the default or published lanes.

## Results

Apple ARM64, Node 24.24.0, single warm self-parse with input preloaded.
Six processes rotate the starting lane. After 108 warmups per lane in
each process, 50 blocks of two parses per lane alternate forward and
reverse order. Results are medians, with wall time interquartile range
and median paired ratios. The duplicate is byte-identical to the default.

| Variant | Wall ms | IQR ms | Thread CPU ms | vs V8 | Paired wall change | Bytes |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| Stock V8 | 3.311 | 3.248–3.408 | 3.306 | 1.000 | | |
| Default | 7.970 | 7.863–8.129 | 7.955 | 2.414 | | 1,602,536 |
| Duplicate | 7.981 | 7.873–8.144 | 7.966 | 2.411 | +0.30% | 1,602,536 |
| Hints | 8.108 | 7.992–8.217 | 8.087 | 2.450 | +1.63% | 1,658,203 |
| Hints and outlining | 7.977 | 7.886–8.141 | 7.956 | 2.411 | +0.29% | 1,646,264 |
| All three switches | 7.719 | 7.601–7.868 | 7.707 | 2.328 | −3.18% | 1,813,449 |

The combined result improved in six of six groups, with paired CPU
down 3.23%. The alternative costs 13.2% more bytes including names
and hints. A separate experiment removed branch metadata and applied
another O3 round. Bytes fell to 1,694,134. Against the concurrent
default, that experiment saved 4.09% wall time and the single-round
profile saved 4.72%. The second round stays experimental.

Separate counters with offset-sensitive branch metadata removed showed
2,654,433 → 1,095,227 Wasm entries, including 232,362 → 28,528
truth tests. Warm TurboFan instruction sizes in bytes were 10,232 →
8,952 for nextToken, 9,584 → 4,728 for next and 3,848 → 912 for
finishNodeAt. These are individual code bodies. Different inlining
decisions can move work elsewhere.

The timed driver checks 422 statements and accepts replacement sources.
A separate Prepared corpus driver trained on the same two external
inputs passed 23 exact AST, 41,890 token including EOF, two API and
three input-replacement comparisons before and after profiled O3.
The separate mutation driver passed 522 cases before and after O3
with the benchmark profile transferred (225 matched hints). The four
previously known setPrototypeOf failures remain outside that set.
No local full Test262 run.
