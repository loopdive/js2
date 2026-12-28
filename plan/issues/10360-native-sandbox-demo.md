---
id: 10360
title: "Run the native sandbox example with browser permissions and show the OS checks"
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
goal: standalone-mode
related: [9505, 9357]
---

# Native sandbox demo

## Implementation Plan

Link a page at `/demos/native-sandbox/` from the home page. Let people change access to an example environment variable, a file to read and a file to write. Run a fixed js2 WASI module in a fresh in-memory host on each change. Keep the existing browser demos' defaults. Show the separate observations from the experimental native builds on macOS and Linux, including the limits of the checks. The browser does not execute native code or request access to the visitor's files.

Verify all eight permission combinations against actual output and file contents, run the existing command host tests and check the layout at wide and narrow widths.

## Result and verification

The homepage links to a fixed WASI guest with three independent switches. The existing command host accepts a sample environment and an optional read-only file system. Existing callers retain the default writable file system and empty environment. The page separates live output from the recorded native tests. It ships no native binaries.

All 14 tests across the new permission matrix and existing Node demo passed. Chrome checked the controls, file output, source and page width at 320, 390, 768, 910 and 1380 px. The same Wasm module built with the experimental native backend on macOS printed the arithmetic result in all three modes. Only the unrestricted build read both sample inputs and created output.txt.
