---
id: 10278
title: Give readable-stream, Zod and mime-db benchmark workers enough time or stack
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
related: [10048, 10244]
---

## Reproduction

In [the catalog refresh](https://github.com/loopdive/js2/actions/runs/52206608056)
on 54cb14dc, the entry checks took 178.266 seconds for readable-stream and
173.804 seconds for Zod. Both static and dynamic performance workers for
each package timed out in code generation at the 120 second limit. Both mime-db drivers instead exhausted the default stack during WasmGC lowering.

## Implementation Plan

Use the existing large graph worker limits for these two packages only.
Give mime-db a 4000 KiB stack and keep its existing 120 second budget.
Keep the measurement inputs, checksum comparison, optimization level and
default limit for other packages. Check both package names in the catalog
and assert the timeout and stack settings used by the child process.

## Validation

The regression tests in `tests/issue-10048-npm-compat-limits.test.ts`
cover the three additional packages, existing large graphs, the TypeScript
override and short-budget controls. The next refresh will determine each
package's runtime verdict. A larger budget alone does not establish
compatibility.

Local mime-db control on d5619747ba800e with Node 25.9.0, a 4000 KiB stack
and a 2600 MiB heap cap produced both measurements without changing the
driver. Static checksum 4/4, dynamic 3/3, three API cases matched. No extra
heap flag is added by this change.
