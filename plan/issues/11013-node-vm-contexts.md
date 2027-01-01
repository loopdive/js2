---
id: 11013
title: "Reuse the original sandbox for Node vm.createContext and runInContext"
status: in-progress
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: stdlib
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10064, 10245, 10475, 10762, 11002]
---

## Problem

The standalone vm planner only pairs runInContext with the special
DONT_CONTEXTIFY global. Node also contextifies ordinary objects in place.
Properties must stay live across calls, including accessors and exceptions.

## Implementation plan

Share the existing vm realm registry and literal Script compiler across
context creation and execution. Preserve the separate global identity of
DONT_CONTEXTIFY and refuse evaluation outside the supplied context.
Check the pinned Node tests for property forwarding and accessors and
exercise reused, frozen and unrelated sandboxes in standalone Wasm.

## Verification

- All 61 cases in the four vm suites passed on the updated sources, including
  CommonJS, WASI and Linear. The same fixture inside an ES module package
  was treated as ESM, so the suite used the normal external temp directory.
- The initial graph missed vm for four original Node v24.24.0 tests
  (context-property-forwarding, create-context-accessors, create-context-arg
  and create-context-circular-reference). The updated graph resolves all
  four, is-context and strict-mode without missing modules or unverified
  operations. The six native controls exited successfully. Graph resolution
  alone does not establish a Wasm pass.
- Checked TypeScript and lint. No general dynamic script execution, arbitrary
  context options or identity of the contextified global proxy as this.
