---
id: 7784
title: "Skip repeated realm initializer calls after successful initialization"
status: in-progress
sprint: current
created: 2026-12-04
updated: 2026-12-04
priority: high
task_type: implementation
area: runtime
goal: ir-full-coverage
related: [7354, 7778, 7779]
assignee: "ttraenkler/codex"
---

# Builtin realm initialization on repeated property access

## Implementation Plan

An instrumented Acorn integration ran the builtin realm initializer 9,876,629 times in a warm self-parse. The initializer accounted for 3.22% of samples on the corresponding optimized build. Most entries came from lookup and function classification after the realm had finished initializing.

Guard the existing initializer calls in builtin lookup, function classification and singleton reads with the instance's completed-state check. Initialization, reentry and failure continue through the existing initializer. Exercise those states in the native kernel fixture. Compare the full Acorn tree and warmed parse time on the same standalone compiler, with identical inputs and optimization settings.
