---
id: 10870
title: "Preserve CommonJS wrapper strictness in prepared Node ES programs"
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
related: [10409, 10851, 10863]
---

# CommonJS code in the ES launcher

## Implementation Plan

- Inventory the pinned es-module .mjs tests with loadTestGraph. Of 138
  in scope, 13 report a CommonJS dependency without a strict directive.
  In five this is the only graph concern. Measure those five unchanged
  on Node v24.24.0 and in the prepared runner before and after the change.
- Keep the Node wrapper's parameter list, receiver, cache, resolution and
  function-body semantics. Use the compiler's support for separate scripts
  to avoid making the ES launcher's strictness apply to each file.
- Test sloppy receivers and mapped arguments next to strict controls in
  tests/issue-10409-node-es-modules.test.ts. Retain diagnostics wherever
  the runner cannot preserve the original goal. Check existing strict
  programs for unchanged output and compare graph construction cost.

## Result

A file record now carries whether the CommonJS body needs a separate
script. The shared wrapper emitter uses a literal Function factory for
these bodies. The prepared compiler builds them as scripts, with the
original five parameters on the inner function. Import helper bindings
are passed to the outer factory. Strict siblings and normal script
launchers still get the direct wrapper.

The parent failed the new graph test. A runtime probe also threw on the
wrong receiver or mapped argument before the change. The mixed program
and the vm probe ran successfully with the new emitter. The 138 graph
rows lost only the strict-directive warning in the 13 affected rows.
Eight of those still have other diagnostics. The five selected tests
passed natively and all five failed on the parent runner. See the PR for
the repeat run and the distinction between linking and execution.

Twenty control graphs kept byte-identical linked output and diagnostics.
Median thread CPU for building and linking the batch was 5.53 ms before
and 5.56 ms after in one local run (31 alternating pairs).
