---
id: 10451
title: "Link Node’s cluster primary in WASI commands"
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
related: [8549, 9576, 10434]
# Generated exports follow the shipped module list.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node cluster primary

The Node library already retains the primary through net, but direct
applications cannot load it. Two Node v24.24.0 cases exercise setup
and disconnection without starting any workers.

## Implementation Plan

- Link the existing Node sources in WASI commands and reuse the process
  setup for argv and environment without demanding stdout for cluster.
- Exercise bare and prefixed imports, scheduling policy, setup events and
  asynchronous disconnect. Keep unsupported process creation explicit.
- Check the original Node bundles and review the blanket cluster exclusion
  in the Node runner. Preserve tests requiring fork and IPC in the counts.
- Measure the cost on a library that does not request cluster.

## Result

The public module now reaches the same primary source as net. The generated
library already had all 211 files. Only the member table has new contents.
The loader checks its existing sets for modules requiring a command process.
Only the test runner implicitly needs stdout.

`tests/issue-10451-cluster-primary.test.ts` compares the two import forms,
Worker construction, both scheduling policies, accumulated options and event
order with Node. The two tests passed. A separate CommonJS command on linear
memory matched Node v24.24.0. The output graphs for path, process and net
matched the base revision byte for byte.

`tests/issue-8549-node-tests-runner.test.ts` now requires cluster to be
measured. Its 79 tests passed. At the pinned Node commit the reviewed list
now admits 4,724 of 5,024 files, up from 4,641. All 83 additions are cluster
tests. This includes cases needing worker processes and IPC, still unsupported.

The standalone runner on the pre-sync change passed six unmodified Node tests
on the pinned v24.24.0 checkout. The four setup-primary tests, disconnect with
no workers and worker construction all produced passes with no unverified
observations. As a control, the worker-isdead test failed at process.execPath.
Across the 83 graphs, only the round-robin domain listener lacked a required
module (domain). The other 76 tests were not run.

The two public benchmark bundles for setup-primary-argv and disconnect with
no workers exited 0 in a separate build with the pending child_process WASI
module. Without that dependency the common helper in the latter stopped at
the child_process import. These bundle checks do not establish the public score.
