---
id: 10464
title: "Deliver Promise lifecycle events to Node async_hooks"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
task_type: feature
area: ir
language_feature: promises
goal: node-compatibility
sprint: current
related: [9327, 9540, 10459]
# The generated inventory mirrors the bindings and the extracted command timer setup.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Promise hooks for Node

Enabling the original Node async_hooks module stops at setCallbackTrampoline.
The module then installs Promise hooks. Node uses them to pair resources with
their creating domain, enter the domain in a reaction and leave it afterwards.

## Implementation Plan

- Let the private Node binding register the four callbacks on the realm.
  Share the existing rejection watcher infrastructure. Programs that never
  name the entry should emit no hook calls.
- Report Promise creation with its parent, settlement, and both sides of
  reaction and thenable jobs. Preserve the continuation context.
- Connect the Node callback trampoline to the runtime boundary. Compare
  event sequences and parent relationships with Node, including disabling
  and replacing hooks, nested work, rejections and await.
- Exercise the original Node sources and track gaps separately.

## Result

The original JS of async_hooks and internal/promise_hooks registers observers
on the existing realm record. The scheduler hides its own waits. Explicit
destroy notifications run on a later turn. Collection-based notifications
still need a finalization signal.

tests/issue-10464-node-promise-hooks.test.ts compares the private events
and the public Node module with Node, including parent and resource identity.
tests/issue-9445-analysis-ends.test.ts checks that an exhausted analysis
discards the round without starting further walks. The generated command
was byte-identical before and after that change.
