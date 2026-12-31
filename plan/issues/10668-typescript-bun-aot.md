---
id: 10668
title: Verify the Bun AOT reference for TypeScript check and emit
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: compiler
goal: npm-library-support
related: [10650, 10658, 10660]
---

## Problem

The TypeScript checker names its Bun executable bun-aot, but the standalone
bundle flag alone allows a JIT runtime. The historical comparison used
Bun's machine-code compiler. A comparison needs to identify what it ran.

## Implementation

Require Bun's explicit AOT mode. Bind the emitted build ID to the measured
binary, record the exact arguments and compiler identity, and reject
version or artifact changes. Preserve the existing workload and timing
boundaries.

## Verification

The command and binary checks run in tests/issue-10668-typescript-bun-aot.test.ts.
The other seven default driver tests passed on Node 25.9.0. The optional Bun
test passed separately with Bun 1.5.0 (9749a871a) on macOS ARM64, checking
12 calls and all 21,738 UTF-16 code units against Node. The ID check also
accepted the archived 418 reference and rejected a fresh standalone bundle
even when paired with a real AOT build log. No native JS² build was needed
for these checks. A comparison requires the same driver revision throughout.
