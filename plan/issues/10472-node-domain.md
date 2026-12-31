---
id: 10472
title: "Link the original Node domain module for WASI commands"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 10459, 10464, 10469]
# The generated inventory mirrors the added Node library source.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node domains in WASI commands

Node's domain module uses the process exception capture callback and
async hooks. The Node test runner can load the original module while
public commands cannot import it. The runner also treats a read of
Function.call to bind a prototype method as dynamic compilation.

## Implementation Plan

- Share the command process dependencies between shipped-modules.ts and
  command-process.ts. Regenerate the library from pinned Node sources.
- Compare public imports, listener binding, membership and async error
  capture with native Node on both command targets.
- Check scripts/node-tests/unverified.mts against actual callable uses of
  Function, eval and constructors. Preserve uncertain verdicts.
- Compare the same eight unmodified Node tests before and after the change,
  with native Node as a control. Report skipped checks and unresolved failures.

## Result

The public library links Node's domain.js for either import spelling on
WASI commands. The list of implicit process users now drives both module
selection and command setup. File callbacks deliver throws to the existing
exception handler before the after hook leaves the current domain.

The runner distinguishes direct Function.call.bind of a known prototype
method from invoking the constructor. It still flags shadowed receivers,
unknown targets, computed reads and constructors. All 87 runner checks and
the three tests in tests/issue-10472-node-domain.test.ts passed, including
the same native trace on WasmGC and linear memory.

For eight original tests under parallel/test-domain-*, Node v24.24.0
passed eight and the standalone runner went from two to six. Both runs
passed nexttick and ee. add-remove and timer had ended unverified.
implicit-binding and implicit-fs had lost the domain on a thrown error.
promise still needs vm. async-id-map-leak still throws a TypeError and
uses the unsupported --expose-gc flag. This is a focused sample.

In an isolated binding benchmark with synchronous scheduling and counted
hook calls, 100,000 successful completions took 3.265 ms before and
3.263 ms after (median of seven process medians, 41 warmed samples each).
This excludes system I/O and Wasm compilation.
