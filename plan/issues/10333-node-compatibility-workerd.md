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

- Keep the dated port tests and upstream path files separate. Make the
  scope of the figures and the Windows-only skip clear.
- Show a Node.js HTTP server running on local workerd through WASI. Explain
  how JS² compiles Node’s JavaScript and the original C parser, the limits
  of the adapter and the comparison with native Node.js.
- Check both the current homepage and its combination with the parallel
  [HTML report](https://github.com/loopdive/js2/pull/10118).

## Result

The [Node.js section](https://js2.loopdive.com/#node-compatibility) keeps the
28 December snapshot of 683 unit tests and 16 upstream path files. A separate
example describes the workerd build. The expandable table compares one
4 KiB echo on eight servers, with a median and a 95th percentile from 400
requests per server. The throughput paragraph uses the five-round control
with eight idle slots per isolate. The
[experiment notes](https://github.com/loopdive/js2/blob/f799f29ef1e5ff30731faad342fa8919e7d0020e/examples/workerd-node/README.md#local-http-latency)
document the setup and all three payload sizes.

## Verification

`tests/issue-10333-node-compatibility-workerd.test.ts` checks the experiment
links, the eight measurements and the separation from the two test counts.
`tests/issue-10302-node-compatibility.test.ts` checks the original totals.
Eleven tests passed across these suites, the Node demo and the browser
bundle. A temporary merge with the HTML report passed all five tests for
the combined page. The 4 KiB figures match the raw request timings and the
published experiment notes.
