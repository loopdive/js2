# TurboFan and JS2 on two mixed workloads

## Where each wins

The [repository run](../../benchmarks/results/latest.md) on 2026-12-28 used Node 25.7.0 on Linux x64.
Counting lower median execution times than JS in [the raw rows](../../benchmarks/results/latest.json)
gives the following results before the changes below. Each column compares one backend with JS independently.

| Suite | WasmGC wins | Linear wins |
| --- | ---: | ---: |
| Strings | 7/10 | 5/10 |
| Arrays | 6/9 | 6/9 |
| Mixed | 2/5 | 2/5 |
| DOM | 0/4 | 0/4 |
| Total | 15/28 | 13/28 |

JS2 wins on splitting strings, array reductions, matrix multiplication and the sieve. JS wins on short
concatenation, trimming, array searches, CSV parsing and all four DOM workloads. The DOM rows also measure
the host interface. In the [npm samples](../../benchmarks/results/npm-compat-perf.json) WasmGC beats JS on
3/55 dynamic inputs (escape-string-regexp, uuid and lit) and 5/54 static inputs. Parsing with Acorn takes
15.42 ms in WasmGC against 7.41 ms in JS. These sample counts carry no information about the sizes of the wins.

## What to specialize

[V8 records types and object shapes during execution](https://v8.dev/blog/maglev).
[TurboFan's inlining heuristic](https://raw.githubusercontent.com/v8/v8/main/src/compiler/js-inlining-heuristic.cc)
uses call frequency, size and an inlining budget. Feedback and deoptimization let the engine specialize hot code
in an open program. JS2 can use profiles for inlining and can guard versions of a function, but it cannot
assume an external input has only the types seen in a sample. Dynamic library calls remain a priority.

For code whose inputs are provably bounded, JS2 can instead spend a build-time budget and ship the answers
in the module. TurboFan works at runtime. It could apply similar transformations when their cost is justified. [V8 uses Turboshaft for both JS and Wasm](https://v8.dev/blog/leaving-the-sea-of-nodes).
Here both kinds of code run in V8.

* **Numeric calls.** In [the mixed suite](../../benchmarks/suites/mixed.ts), the argument to a loop is
  `29 + (i & 1)`. The [pair analysis](../../src/ir/analysis/number-pairs.ts) also follows conditional literals
  and short arithmetic chains. The [call rewrite](../../src/ir/passes/fold-call-pairs.ts) evaluates both
  argument tuples using the existing bounded evaluator. It considers direct f64 calls with one varying argument
  and a callee containing a loop or at least ten instructions. It leaves argument evaluation in place
  and chooses the answer using the runtime value. An observable write, throw, incomplete evaluation or indistinguishable
  inputs such as opposite signed zeros keep the original call. The benchmark still runs its outer loop.
* **String search.** `includes` and `indexOf` on the same text and needle can run two identical scans in
  separately guarded branches. [The reuse pass](../../src/ir/passes/guarded-searches.ts) saves the index
  in a local for matching string arms in the same instruction list. The first branch must run whenever
  the second one does. The receiver, needle and start must agree. Changing the input on the next iteration
  repeats the search. Non-string methods still execute independently.

## Local comparison

Baseline d4f8ee8542 and the changes above, Darwin arm64, Node 24.24.0, V8 13.6.233.17-node.66.
Median foreground thread CPU time in microseconds per call, with the interquartile interval in parentheses.
The machine was busy, so elapsed time alone varied considerably. The small gap between linear and V8 on
text search falls within the observed variation.

| Workload | V8 JS | WasmGC before | WasmGC after | Linear before | Linear after |
| --- | ---: | ---: | ---: | ---: | ---: |
| mixed/fibonacci | 116.8 (116–121) | 123.2 (122–126) | 33.8 (33.8–34.1) | 122.5 (122–131) | 33.8 (33.8–35.2) |
| mixed/text-search | 316.1 (301–330) | 597.0 (576–615) | 417.1 (405–435) | 478.1 (464–489) | 303.6 (295–310) |

Use the two definitions from `mixedBenchmarks`, their JS functions, and the same TypeScript stripping and
numeric wrapper as the harness. Compile both revisions via `compilePreparedBenchmark` with `optimizeLevel: 4`,
targets `standalone` and `linear`, without the additional LLVM step used in CI for linear. Instantiate once.
Rotate the five implementations by one position after each round. Discard eight warmup rounds and measure
31 rounds of 80 calls with `process.threadCpuUsage()`, checking the sum each round. The per-call answers
are 731344958 and 235000 respectively. A separate `--trace-opt --trace-deopt` run confirmed TurboFan
optimization of both JS entry functions. Compilation, startup and background JIT work are outside the measurement.

The numeric binaries fell from 383 and 418 bytes to 92 bytes each. Text search fell from 53378 to 53324 bytes
and from 80895 to 80869 bytes. No benchmark inputs or timing thresholds changed. These two results do not
establish an improvement for the npm sample or the full suite.
