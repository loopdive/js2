---
id: 10246
title: "Exercise the published LinkeDOM worker with parseHTML in npm compatibility"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
assignee: ttraenkler/codex
priority: high
reasoning_effort: medium
feasibility: medium
task_type: implementation
area: benchmarks
goal: npm-library-support
sprint: current
---

## Implementation Plan

- Pin the registry tarball of LinkeDOM 0.18.15 and the matching Git revision.
  Use the public `linkedom/worker` build, the self-contained ES module
  for workers, for the entry probe, original units and both benchmarks.
- In the npm catalog and performance registry, exercise `parseHTML` and
  read the parsed text from nested elements. Change the text using a seed
  supplied after compilation and compare against native Node.
- Inventory the 41 unit files that `test/index.js` collects in the HTML,
  interface, shared, SVG and XML directories. Adapt synchronous tests
  using public exports. Keep every selected file as one case and preserve
  the original assertions. Report deferred files, native and Wasm counts.
- Add the adapter and scripts to the report generator. Test pins, checksums
  and real parse behavior. Keep the published report under CI ownership.

## Verification

Node 25.9.0 passed all 37 selected original test files. The generated static
and dynamic JavaScript drivers match the public worker for seeds 0, 1
and 4381. Four files remain deferred because they require private modules
or asynchronous delivery. Full Wasm results and timing remain pending
the npm compatibility CI run. Local machine load exceeded the test limit.
