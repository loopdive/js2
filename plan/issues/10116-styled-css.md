---
id: 10116
title: Measure actual CSS template interpolation in the npm compatibility report
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
sprint: current
feasibility: easy
reasoning_effort: medium
task_type: performance
area: benchmarks
goal: npm-library-support
related: [10085, 10105, 10114]
---

## Problem

The availability check for styled-components adds a constant to the input length when the css
export is a function. Its static optimized Wasm module is 201 bytes. It runs no CSS operation.

## Change

Both drivers now call the published css tagged template with the original input as a substitution
inside a rule, join the returned fragments and consume the resulting length. The package version,
import, seed logic, static input and dynamic comments stay unchanged. There is no DOM or rendering
claim. Series styled-css-v1 uses the history separation in #10085 (PR #9853). Keep the old scores
associated with the old operation.

## Evidence

- Node 25.9.0, bb94d9d0 with the history plumbing from #9853, deferred ESM lookup from #9874 and
  cold script handling from #9878. Test the combination again after those dependencies land.
- The two final generated drivers were byte-identical to the measured drivers. Both import-free
  standalone O4 modules matched Node over five different input seeds and five batch sizes each,
  including zero iterations, and the native output matched the complete rule text.
- Dynamic checksum 46, static 17. Across nine pairs per lane, median paired speeds were 0.565× and
  0.762× Node. The modules measured 1,241,565 and 1,241,207 bytes. Separate cold times were 9.88
  and 7.64 ms in Wasm and 4.84 and 4.50 ms in Node. These local runs were under concurrent load.
  Do not compare the new timings with the availability check as a speedup or slowdown.
- Three focused tests enforce tag invocation, result consumption, input generation and workload
  identity. Two catalog invariants passed as well. No published or historical data was edited.
