---
id: 9984
title: "Run the Axios byte estimator unit file with Node globals"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: easy
task_type: bugfix
area: testing
goal: npm-library-support
related: [9847, 9969]
---

# Run the Axios byte estimator unit file with Node globals

[Axios 1.16.1](https://github.com/axios/axios/blob/1337d6b537afb2d3f501074c8ac4ef4308221197/vitest.config.js)
runs its unit project under Node. Two estimator cases use Buffer to create
input or compute the expected byte length. The default web target runs the
file but lacks Buffer.

Pin the worker platform for this file before compilation. Keep the upstream
test source, 240-second deadline, native oracle, selected files and score
calculation intact. Verify the 49-file inventory and all five estimator results.
Leave the other 32 selections in place until their import graphs and platform
behavior have been checked. The package entry probe remains separate.

## Verification on 2026-12-27

On the original file at commit 1337d6b537af the generated source had
SHA-256 `7165e92490b941a24f3623b7ba43837f67c9c9b3087352fe563cf21f6c8f9e7f`
in both paired workers. Native Node passed 5/5. Standalone IR passed 3/5
on web with two missing Buffer errors and 5/5 on the Node target.

The inventory test passed. In a separate checkout the filtered adapter
compiled and validated a 4,221,647-byte standalone module with all five
original callbacks passing. To reproduce, run
`DOGFOOD_AXIOS_FILTER=tests/unit/estimateDataURLDecodedBytes.test.js JS2WASM_EVAL_ENGINE=interpreter node --import tsx tests/dogfood/axios-upstream-suite.mjs --json`.
The other 226 callbacks were not rerun here.
