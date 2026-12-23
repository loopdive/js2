---
id: 8837
title: "IR: make it readable, describe its instructions once, share one flow analysis"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [3030, 8838, 8839, 8840]
---

# Three things our IR can take over from Google's JSIR

Parent issue, only lists its children. JSIR (`google/jsir`) prints its IR as text that its tests compare with, declares
each operation once, and runs its analyses on one dataflow framework. We have had none of the three.

| Child | What |
|---|---|
| 8838 | A source file with its IR as comments behind each line, and small programs kept that way as tests |
| 8839 | The same view for types: what the compiler proves, what stays open and why, with a count (`8839-type-view.md`) |
| 8840 | The remaining lists of operand fields (`runtime/verify.ts`, `passes/inline-small.ts`, `async/async-linear-prepare.ts`) read the table from 8838 |
| not filed yet | The flow analysis of PR 8393 on the finished IR, in small steps |
