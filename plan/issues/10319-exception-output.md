---
id: 10319
title: "Read native stdout in the optimizer exception checks"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: bug
area: compiler
goal: correctness
related: [7168]
---

## Problem

The unoptimized exception test captures the host console. The default
target now writes to the standalone output buffer. Four programs fail
with empty output on main before the test can check the O3 build.
The standalone comparison can also accept two empty strings.

## Implementation Plan

Use one list of build options for the shape and execution checks.
Read the standalone module's own output after startup. Keep WASI
output via fd_write. Apply each original expected transcript to all
three configurations and compare optimized and unoptimized executions.
Keep the async fixture and the checks on try_table types.

## Results

Four failures reproduced in tests/issue-7168-optimize-exceptions.test.ts
on unmodified main. With the new harness all 26 tests passed, including
five programs on deferred standalone, standalone and WASI before and
after O3. All five have exact output assertions, including the async
result of 30. The checks reject optimizer warnings, unexpected WASI
stderr and nonzero exit status. The suite uses the shared native output
and WASI readers and gives the worker time to report each build.
