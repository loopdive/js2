---
id: 10279
title: Let the source-map entry load its Node dependencies for SourceNode
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: testing
goal: npm-library-support
related: [10244, 10253]
---

## Reproduction

Both source-map drivers failed at instantiation in the [catalog run](https://github.com/loopdive/js2/actions/runs/52206608056).
The same dynamic driver on d5619747ba800e threw MODULE_NOT_FOUND for fs.
The package entry loads SourceMapConsumer as well as SourceNode and that
loads lib/read-wasm.js, which requires fs before its first call.

## Implementation Plan

Request the standalone Node platform and empty instance-local storage
for source-map. The package entry and both drivers use these options.
Keep the published module, SourceNode operation, samples and Node oracle.
No host filesystem access is needed. Loading the package does not prove
that SourceMapConsumer can read and instantiate the nested mappings.wasm.

## Validation

Check the entry options and a neighboring package in the catalog tests.
Run both standalone performance drivers and compare the three strings
individually in the dynamic driver.

The local static driver spent 77.65 s in Prepared code generation and
41.77 s in optimization. The 119.45 s total before measurement leaves
under a second of the short worker budget. Give this graph the existing
large package limit. Static checksum 1/1. The dynamic control returned
lengths 1, 3 and 4 for the three source strings, matching Node.

Regression coverage in tests/issue-10244-npm-popular.test.ts.
