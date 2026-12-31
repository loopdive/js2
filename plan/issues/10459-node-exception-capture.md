---
id: 10459
title: "Support Node uncaught exception capture callbacks"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: bug
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8802, 9626, 10451]
# 2026-12-29 — regenerate the embedded library from the process and entry sources.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node exception capture

The original Node domain module reads process.hasUncaughtExceptionCaptureCallback
on load. Both that method and the setter currently report an unavailable API.
This also blocks the domain listener test in the cluster suite.

## Implementation Plan

- Store the callback per Node environment and use the pinned internal/errors
  definitions for argument and duplicate registration errors.
- Match the ordering of monitors, capture and uncaughtException in
  lib/internal/process/execution.js. Cover registration changes during a
  monitor callback and exceptions thrown by the handler itself.
- Check actual Node test files with the prepared library and compare
  compiled WASI commands with Node. Test interactions with domain using
  the original module. Report unsupported behaviors separately.

## Result

The loader owns the capture state. The monitor runs first and can change
the handler for the current error. The entry code forwards each event with
its actual arguments and avoids rest and spread on the ordinary listener
path. On Node v24.24.0, 100,000 calls with a monitor and an ordinary listener
took 4.46 ms before and 4.24 ms after (median of four process medians).

`tests/issue-10459-node-exception-capture.test.ts` compares seven cases
on each of WasmGC and Linear with native Node, including an error thrown
again on the next tick, a rejected promise and a failing capture handler.
The prepared runner resolves `domain` in 50 domain test graphs and in
`parallel/test-cluster-rr-domain-listen.js` on Node v24.24.0. Resolution
alone does not establish a pass. Creating a domain still needs
`async_wrap.setCallbackTrampoline`. The command module list is unchanged.
Native abort flags, diagnostic reports and interception of top-level
throws outside the Node entry point remain out of scope.
