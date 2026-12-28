---
id: 10321
title: "Keep O4 when Binaryen writes BrOn diagnostics without a separator"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: bug
area: compiler
goal: performance
related: [10317, 8977]
---

## Problem

A separate Prepared-IR correctness build of Acorn produced two exact
Binaryen BrOn diagnostics joined without a newline. The npm driver
stepped down from O4 to O2 even with the line-based retry.

## Implementation Plan

Match complete copies of the diagnostic and optional line endings in
the original output. Keep the same level check, retry, deadline and
warning. Exercise concatenated messages and an invalid suffix in
tests/issue-8977-static-branch-hints.test.ts.

## Results

The new case in tests/issue-8977-static-branch-hints.test.ts failed
against the previous retry logic. All 117 branch profile, optimizer
budget and inlining tests passed with the new matcher. They cover
two exact copies with no separator and two trailing line endings,
the original CRLF case, an invalid suffix, unrelated diagnostics
and the emitted direction from a trained profile.
