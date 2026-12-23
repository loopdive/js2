---
id: 8245
title: "Separate simple catch parameters from function-body var bindings"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [3783, 7624, 8244]
assignee: "ttraenkler/codex"
---


## Problem

The repeated-var check counted a simple catch parameter as another declaration
of a function-body var. The two bindings have different environments. The
handler already installs its own payload slot and restores the outer scope.

## Resolution

For declarations directly in the function body, count the other bindings
without including simple catch parameters. Keep a separate cache for the
conservative count used for nested declarations. A var initializer inside
a same-name handler, a second var, a destructured catch parameter and other
declaration collisions still require the existing proof.

## Verification

- Check nested handlers, shadowing function parameters, assignment and finally
  against Node. Exercise both cache modes and keep ambiguous overlaps out.
- On 375e81ce7da04 and Test262 b363f29d3c43 the selection of 44 ES5 and
  ES2015 redeclaration failures gains three verified standalone ES2015 passes
  independently of the block shadowing change.
