---
id: 10475
title: "Compile literal Node vm scripts with sandbox inputs and callbacks"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 10064, 10245, 10472]
---

# Literal scripts in a new Node context

Node's test-domain-promise.js invokes a script with lexical declarations,
calls, a Promise and a callback that closes over several sandbox inputs.
The public vm module rejects that script and the standalone test loader
cannot yet supply the program-specific vm module.

## Implementation Plan

- Extend the existing src/node-library/vm-module.ts script analysis and
  vm-context.ts realm emitter. Share one context identity per sandbox.
  Reject references without a binding or unsupported execution semantics.
- Reuse the same analysis for direct calls from Node's own CommonJS test
  graphs. Keep unsupported scripts visible, including conditional loads.
- Compare foreign intrinsics, closures, callback receiver behavior,
  completion values and negative controls against native Node. Exercise
  both the public compiler and the unchanged original Node tests.
- Measure the work added to existing compilation and check previous
  vm, domain and runner suites.

## Result

The public linker and the Node test loader share one vm planner. Script
analysis in vm-script.ts preserves the existing closed-value and single
binding cases. Fresh inline data objects can also provide inputs to
expressions, lexical declarations and closures in the foreign realm.
Graphs with new realms require whole-program compilation.

All 54 tests in the three vm suites passed, including
tests/issue-10475-node-vm-scripts.test.ts. The existing vm and non-vm
linker samples produced byte-identical output. Median time to link and
serialize the vm sample was 1.014 ms before and 0.905 ms after.

Of seven selected unchanged Node v24.24.0 tests, three now pass instead
of zero (domain-promise, buffer-bytelength and vm-set-property-proxy).
All seven compile. Dynamic-code verification still blocks querystring and
util-promisify. Buffer allocation expects a different RangeError message
and trace-events-vm needs process.execPath. Native Node passed all seven.
