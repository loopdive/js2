---
id: 10333
title: "Show what the Node.js port runs and how the workerd HTTP experiment compares"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: medium
horizon: s
feasibility: high
task_type: feature
area: website
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10302, 10324]
---

# Node.js compatibility on the homepage

## Implementation Plan

- Describe the Node.js code that JS² compiles, the resources a host must
  supply and the limits of the port. Link the runnable programs and guide.
- Keep the dated js2 unit tests and upstream path files separate. Preserve
  the Windows-only skip and the per-file CSV.
- Give the local workerd experiment its own scope, parser and HTTP checks,
  limitations and reproducible comparison with native Node.js.
- Check the published links, test the figures and inspect the production
  build at narrow and wide viewport sizes.

## Result

The [Node.js section](https://js2.loopdive.com/#node-compatibility) keeps the
28 December snapshot of 683 unit tests and 16 upstream path files. It also
links the browser programs and describes the local workerd experiment.
The [measured revision](https://github.com/loopdive/js2/blob/f799f29ef1e5ff30731faad342fa8919e7d0020e/examples/workerd-node/README.md#local-http-latency)
documents the builds, parser checks and benchmark method. The site's
latency CSV gives the median and 95th percentile for each of the 24 groups
of 400 requests. The table shows the 4 KiB echo. The throughput paragraph
uses the separate five-round comparison with eight idle slots per isolate.

## Verification

The homepage test reads the two downloads and checks the cards, progress
bars, upstream skip and eight table rows. All ten tests in the homepage,
Node demo and browser bundle suites passed. Type checking and the Vite
production build passed. In Chrome, both downloads matched the source files,
the table opened with the keyboard and fit at widths from 320 to 1440 px,
and all three examples ran. The HTTP responses differed only by date.
Node decompressed the gzip output to the original bytes.
