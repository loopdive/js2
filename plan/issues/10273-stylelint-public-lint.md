---
id: 10273
title: Verify the public Stylelint lint API on standalone Wasm against Node
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: test
area: testing
goal: npm-library-support
related: [10253, 10263, 10270, 10271]
---

## Reproduction

An entry can initialize and expose a lint function while the asynchronous API still fails.
Keep the historical performance operation comparable. Check the real public API separately
on the checked-in package with its default JSON formatter and no-empty-source.

## Acceptance

Compare error status, warning count, rule, severity and location to Node and a fixed expectation.
Exercise empty and valid input repeatedly in the same instance and fail on any discrepancy,
unsettled job or rejection. Report compile, module compilation, initialization and call times
separately. Do not write to the website data.

## Measurement

December 28, Node 25.9.0, Stylelint 17.14.1, standalone IR. Tested with
819d8d68563323 and the console changes from 42362606a3011d. Both are needed.
All 64 paired calls matched. The binary was 37,885,900 bytes with 11 diagnostics.
The compiler took 242.23 s, Wasm compilation 167 ms, initialization 2,004 ms
and the first empty lint 297 ms against 58.5 ms on Node.

The median paired speeds across 24 warm pairs per case were 0.193× for empty
CSS and 0.245× for valid CSS. Another compile ran at the same time. This is
a functionality check with provisional timings, limited to a single rule.
