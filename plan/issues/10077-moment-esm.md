---
id: 10077
title: "Measure Moment through its published ESM entry"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [6702, 8054, 8815]
---

## Problem

The Moment 2.30.1 CommonJS loader calls an alias of require with a
computed locale path. The Prepared performance lanes reject that graph.
The published package also provides an ES module in its jsnext:main field.
It supports the same date operation without a CommonJS loader.

## Implementation Plan

- Select the published ESM file in the Moment performance specification
  shared by the Node oracle and both standalone drivers. Label it ESM.
  Preserve the catalog's CommonJS entry, test suite, date inputs,
  runtime seed selection, format and length checksum.
- Verify the tarball metadata and both exact formatted dates against
  the package entry. Check that the generated drivers retain the same
  operations. Keep compile-intensive probes separate from the unit test.
- Run the two official performance reports with checksum verification,
  then check full UTF-16 output in a separate standalone diagnostic.
- Reuse the common entry resolver and driver generator without adding
  a package-specific loader or compiler exception.

## Result

The focused regression passed with the pinned Moment 2.30.1 package.
Both official local reports on Node 25.9.0 measured O4 with a checksum
of 10 in Wasm and Node. The paired median speed ratios were 0.256×
for runtime input and 0.211× for fixed input. The original package
entry remains `package/moment.js`. Computed locale loading through
CommonJS is outside the scope of this measurement.

A separate import-free standalone O4 control returned the length and
each UTF-16 code unit of the formatted result. With seeds 0 and 4381,
it produced `2020-01-02` and `2021-02-03` respectively, matching
both the CommonJS and ESM builds in Node.
