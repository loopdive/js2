---
id: 10469
title: "Deliver callback and Promise file requests as Node async resources"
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
related: [9511, 10464]
# The generated inventory mirrors the changed Node bindings.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Async resources for file requests

The original test-async-hooks-enable-recursive.js installs a second observer
while its first fs.access request is being initialized. The binding currently
calls oncomplete directly and no observer sees either request.

## Implementation Plan

- Compare the pinned Node runtime with the linked command on nested callback
  and Promise requests, both fulfilled and rejected.
- Give fs/answers.js one completion mechanism using the original internal
  async_hooks ID, trigger, lifecycle and resource stack operations. Preserve
  the receiver and continuation frame. Keep synchronous file operations outside
  the asynchronous path.
- Dispatch destroy notifications after completion and before later turns,
  including when a callback schedules another request.
- Compare resource identity, parentage, provider numbers, observer changes
  and callback order against Node. Check the original recursive observer test,
  file and timer regressions, and the generated inventory.

## Result

The optional fs/requests binding uses the original internal/async_hooks
module for FSREQCALLBACK and FSREQPROMISE. Both enter the same resource
scope and queue destruction in a finally block. The scheduler processes
microtasks after each completion and delivers destroy events before the
next batch of I/O. A standalone access without hooks omits this binding.

tests/issue-10469-node-fs-async-resources.test.ts compares the lifecycle
and trigger relationships with Node on both targets. The pinned original
test-async-hooks-enable-recursive.js now passes. Forced collection and
verification of code generated at runtime remain separate limitations.
