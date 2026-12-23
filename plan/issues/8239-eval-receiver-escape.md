---
id: 8239
title: "Distinguish verified receiver-free eval sources from unknown eval"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7363, 8134, 8238]
assignee: "ttraenkler/codex"
---

## Receiver escape in direct eval

A sloppy caller can expose the realm global through its receiver. An unknown
direct eval must therefore count as an escape. When the exact call already
owns a verified Script source, inspect that source for receiver use. A nested
direct eval or arrow reading the caller receiver still counts. A missing
source, another call, a receiver passed separately and writes through aliases
retain their original checks. Do not relax global identity checks for other
functions or for a different invocation with the same spelling.

## Verification

Run the receiver controls, the dynamic code admission suites and a matched
52-file Test262 selection before and after the change. Compare both main and
the strict declaration provider from #8238. The provider makes the two ES5
strict-source var-env texts available to this proof. A broader experiment
based solely on possible writes to the global key admitted programs covered
by existing refusal tests and was discarded.
