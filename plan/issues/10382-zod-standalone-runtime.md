---
id: 10382
title: Keep shared built-in algorithms out of the optimized realm dispatcher
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [6985, 8455, 10244]
---

## Reproduction

On 2026-12-28, main `b40d99c3a9da` with Node 25.9.0 compiled the pinned
Zod 4.6.7 dynamic workload in 113.0 seconds before optimization. Both the
raw and the optimized standalone modules threw on all three values of
`z.string().min(2).safeParse(input)`. Node returned 0, 1, 1 for the success
flag on `"x"`, `"ok"` and `"good"`. The spread in `checks.minLength(...args)`
is addressed in [the namespace spread change](https://github.com/loopdive/js2/pull/10147).

## Implementation Plan

With the namespace spread change in an isolated tree, four early profiles
attribute 25.9–29.2% of exclusive samples to `__realm_builtin_caller`.
Binaryen folds single-use built-in bodies back into the dispatcher that
#8455 split. It grows from 13,929 bytes and 48 locals to 425,367 bytes and
1,558 locals. Keep these shared functions separate with the existing
`--no-full-inline` rule for deliberately outlined code. Match the colon
in `__realm_builtin:` so the dispatcher itself keeps its normal policy.

Check that wasm-opt retains the functions, inlines ordinary siblings and
still returns the expected value. Compare the same raw module with and
without the rule against Node on the pinned Zod and tslib workloads and
a small dynamic built-in call. Check module size and warm time separately.

## Results

The rule in `src/optimize.ts` protects the shared built-ins from Binaryen's
full inliner. The #6985 test now uses the compiler's name reader in place
of a private Wasm decoder. It checks both the colon prefix and a similarly
named ordinary function. A missing executable skips the test. A failed
optimization with an executable present fails the test.

On 2026-12-28, Darwin arm64, Node 25.9.0, wasm-opt 132, the Zod dispatcher
fell to 11,308 bytes and 99 locals. In the baseline, V8 spent 432 ms in
Liftoff and another 2,283 ms in TurboFan on this one function in a traced
run. With the new rule V8 reported 0 and 16 ms. The early profiles still
included work before TurboFan finished.

In ten fresh Node processes per variant, alternating which ran first, these
were the medians through the first call to the dynamic export with arguments
`(1, 4381)`. The module has no separate initialization export. The total starts
at `new WebAssembly.Module`. Peak RSS covers the whole Node process.

| Zod | Before | After |
| --- | ---: | ---: |
| Wasm module compilation | 16.46 ms | 15.76 ms |
| Instantiation | 19.76 ms | 17.30 ms |
| First call | 231.26 ms | 17.71 ms |
| Total | 268.28 ms | 53.13 ms |
| Peak RSS | 1,387,080 KiB | 122,600 KiB |

For each package optimize the **same raw standalone-dynamic binary** with
`optimizeStandaloneLaneBinary` and without debug names. Both Zod measurements
use `b40d99c3a9da` plus #10147 at `a00bf78cd1e2`. The 7,824,456-byte raw
binary exceeds the report's O4 ceiling, so Zod uses O2. The two O4 controls
omit Flatten on both sides. Both Zod and tslib match all three individual
Node results on each side and have no Wasm imports.

| Warm workload | Node | Before | After | Bytes before → after |
| --- | ---: | ---: | ---: | ---: |
| Zod 4.6.7 | 2.561 µs | 12.232 µs | 12.144 µs | 6,418,654 → 6,408,314 |
| tslib 2.9.1 `__assign` | 18.0 ns | 179.6 ns | 138.2 ns | 485,065 → 485,905 |
| Alternating `Array.isArray` and `Number.isFinite` | 5.2 ns | 17.8 ns | 17.8 ns | 56,866 → 56,887 |

Use four fresh processes with reversed orders, two instances per Wasm
variant and one native reference. Rotate order with `blockOrder`. Use seed
4381, 30 warmup rounds and 80 timed rounds per process, with 288, 21,000
and 225,000 operations per round respectively. Check every batch against
Node. The table shows median wall time per operation after averaging the
two copies within each round. The paired reduction for tslib is 23.6%
(95% block bootstrap interval 21.9–24.1%). Intervals for warm Zod and
the small control include zero. The measured Zod gain is in cold startup.
