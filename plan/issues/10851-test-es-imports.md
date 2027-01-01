---
id: 10851
title: "Link dynamic ES requests in the prepared Node test runner"
status: done
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 10409, 10580]
---

# Dynamic imports from ES files in the Node survey

## Implementation Plan

- Check the graph of the pinned Node es-module suite. Eight in-scope .mjs
  entries have only one-argument dynamic imports of literal relative URLs
  to .mjs files, yet the collector flags those imports as unverified.
- In sourceFacts use the existing bounded request analysis for ES callers.
  Reuse importedFile and the runner's file graph. In modulesOnNodeLibrary
  preserve file-relative resolution and import.meta, including in cycles.
- Compare native Node and prepared Wasm for lazy ordering, URL aliases,
  computed choices and thrown errors. Keep unknown requests, external
  files and unsupported attributes visible. Verify an intentionally bad
  runtime choice cannot turn into a pass through a caught rejection.
- Repeat the inventory and time graph construction on controls. Keep the
  pinned test sources, verdict criteria and the published counts intact.

## Result

ES and CommonJS callers share bounded request analysis and the runtime
check for computed choices. Literal ES imports keep the original syntax
and use the caller's URL map. The linker reuses parsed sources for the
import.meta and import edits. Static edges alone determine eager linking.

Of the eight entries above in Node v24.24.0, three now have no unverified
graph requests (previously zero). The other five retain diagnostics for
attributes, custom loaders or unresolved requests. This is a graph count.
Only the prepared runner can determine a test verdict.

The seven focused cases in `tests/issue-10409-node-es-modules.test.ts`
passed. They cover native and prepared execution, a shadowed helper name, equivalent URLs, a throwing module and
a caught unexpected choice. Twelve static ES and dynamic CommonJS controls
kept byte-identical linked programs and diagnostics. Median thread CPU
time for graph construction and linking the twelve was 8.65 ms before
and 7.72 ms after in one local run (31 paired samples).
