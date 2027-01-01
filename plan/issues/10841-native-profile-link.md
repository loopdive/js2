---
id: 10841
title: Optimize calls between native command parts when using a saved profile
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [10652, 10733]
assignee: ttraenkler/codex-astra-profile-link
---

## Implementation Plan

A native command can place a caller and a frequently used callee in separate
LLVM inputs. Let the linker import the hot paths on Apple targets with the
matching compiler and linker. Retain the current split to bound each input.

- In src/native/build-executable.ts keep the source layout decision with
  programParts. Apply ThinLTO to the final use of a saved profile on a split
  command. Preserve profile collection, automatic training, object reuse and
  the flags for a single module.
- In the native profile tests exercise the selection on both sides of the
  split and with different drivers. Preserve diagnostics for stale profiles.
- Verify outputs on separate training inputs and full workloads, comparing
  the native commands and their two Wasm counterparts with the base.
  Compare execution time and file size before choosing the final scope.

## Result

Use ThinLTO for saved profiles on partitioned commands with a plain Apple
driver and an Apple target. The build looks for a second code file before
enabling imports. Separate entry and data files alone do not qualify.
The profile diagnostics and automatic training path are unchanged.

The measurements below used Apple clang 21 and package tests for training.
The two Wasm outputs matched the base byte for byte for both programs.
Every fresh process returned the expected answer twice.

| Workload | Rounds | Second call, ms | Faster pairs | Start through first call, ms | File size, bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Acorn | 36 | 137 to 126 | 34 | 142 to 130 | 4,207,488 to 4,943,776 |
| Marked | 12 | 261 to 253 | 10 | 262.5 to 263.5 | 3,859,216 to 4,169,888 |

The numbers are medians, with the base first. Marked's start time showed
no clear gain. Both executables grew. No change to unprofiled builds.
