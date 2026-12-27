---
id: 10216
title: "The website says what eval can do today"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: docs
area: website
goal: performance
related: [10186, 1584]
---

# #10216: the website says what eval can do today

## Problem

The section "Code from eval" on the benchmark page shows the js2 interpreter, which was removed (#10186), and QuickJS as
if it were a competitor. The homepage promises an interpreter for code that only exists at run time. The project lead
decided on 2026-12-27 to link QuickJS on demand and to take the section down until then.

Measured on main 871e42fd3 with a text built at run time, for WasmGC and linear memory: direct `eval` stops the module
with the trap `unreachable`, which `try` does not catch. Indirect `eval` and `new Function` throw "Not supported by js2".
Texts that the compiler can work out give the right result.

## Implementation Plan

- `website/public/benchmarks/performance.html`: the section goes, and with it the code that only it used
  (`dynamicCode`, the column `prepared`, the attribute `baseline`). The raw samples stay as a file.
- `website/index.html`: the three places that promise an interpreter say what works and what does not.

When QuickJS is linked, the section returns with new measurements, and QuickJS as a part of js2.

Quality: only removals and text.

Tests: `tests/issue-10056-benchmark-targets.test.ts` and `tests/performance-page-benchmark-sources.test.ts` cover the
pages.
