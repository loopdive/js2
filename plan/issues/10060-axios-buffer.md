---
id: 10060
title: "Supply Node Buffer to the Axios data URI unit tests"
status: done
completed: 2026-12-27
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: easy
task_type: bugfix
area: testing
goal: npm-library-support
related: [9984, 9969]
---

# Supply Node Buffer to the Axios data URI unit tests

Axios 1.16.1 uses `Buffer` in both its
[original unit tests](https://github.com/axios/axios/blob/1337d6b537afb2d3f501074c8ac4ef4308221197/tests/unit/fromDataURI.test.js)
and its [data URI decoder](https://github.com/axios/axios/blob/1337d6b537afb2d3f501074c8ac4ef4308221197/lib/helpers/fromDataURI.js).
The existing web graph passes the two rejection cases. The other ten callbacks
fail with `Buffer is not defined`. All twelve pass in native Node.

## Implementation Plan

1. Pin the data URI file in `tests/dogfood/axios-upstream-suite-pin.json`.
   Keep the estimator on Node and all existing file selections intact.
2. In `runHarness` in `tests/dogfood/axios-upstream-suite.mjs`, keep the
   original native module and prepend a real `node:buffer` import and global
   assignment only to the pinned standalone module. Retain the package graph,
   upstream assertions, 240-second deadline and scoring.
3. In `tests/dogfood/npm-small-upstream-suites.test.ts`, check the pin and
   share the per-file assertions for the five estimator and twelve decoder
   cases. Run the inventory test and the filtered original decoder suite.
4. Verify all twelve names and results against the native oracle, including
   the two rejection cases. Check that the published decoder and exercised
   branches agree under both dependency resolutions. Record the module size
   and compile time separately from the outcomes.

## Verification

On f044b0e with Node 25.9.0, the pinned Axios 1.16.1 data URI file
passed 12/12 natively in both runs. Standalone passed 2/12 before the
change and 12/12 afterward. The ten missing `Buffer` errors disappeared.
The two rejection cases passed throughout.

The generated native module was byte-identical across runs. Its SHA-256 was
`a3dacbca1f9a78b4014504580baeb232a7143fad93c84b53a547756cb62be33f`.
Only the two setup lines changed in the generated standalone module.
Both dependency resolutions selected the identical published decoder.
As an independent JavaScript check, V8 reported the same executed blocks
and counts in that decoder for each callback with Node resolution and
with the package's browser mapping.

The validated standalone module grew from 3,226,396 to 5,086,867 bytes.
The two individual compiles took 33.600 and 73.032 seconds. Both were
within the existing deadline. The inventory test passed.
The estimator passed 5/5 natively and 5/5 in validated standalone Wasm.
The two focused runs covered 17 of the selected 231 callbacks.

To reproduce the focused runs, set `JS2WASM_EVAL_ENGINE=interpreter` and
run `node --import tsx tests/dogfood/axios-upstream-suite.mjs --json` once
with `DOGFOOD_AXIOS_FILTER=tests/unit/fromDataURI.test.js` and once with
`DOGFOOD_AXIOS_FILTER=tests/unit/estimateDataURLDecodedBytes.test.js`.
