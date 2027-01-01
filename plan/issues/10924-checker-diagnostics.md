---
id: 10924
title: Verify every TypeScript checker diagnostic outside the timed interval
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: npm-library-support
related: [10897]
---

## Problem

The 21,738-code-unit Build 418 answer contains all emitted JavaScript but
only the count and two of 40 diagnostics. An incorrect middle diagnostic
can survive every reference check even when all twelve answers match.

## Implementation Plan

- Preserve the timed result and its pinned digest. Extend the existing
  workload and entry with an explicit verification request for all ordered
  diagnostic codes, start positions and flattened messages.
- Check this evidence together with the complete original answer in
  Node, Bun AOT, the raw module and the two native verification processes.
  Keep extra formatting outside training and timing.
- Prove that a changed middle position or message is rejected even when
  neither the byte count nor the upstream answer changes. Exercise the
  small native and Wasm fixtures and document the new verification contract.

## Verification

The harness suite passed all 14 tests on Node 25.9.0 with Bun AOT 1.5.0.
The extra verification answer is 24,242 UTF-16 code units. A wrong start
offset or message in diagnostic 20 now fails even at the same byte count.
The native verifier retains all twelve ordinary results and checks a
thirteenth expanded answer. The timed result retains its archived digest.
The regression in tests/issue-10924.test.ts also checks that the extra
request leaves the following ordinary answer unchanged. No full native
TypeScript build or throughput measurement was performed.
