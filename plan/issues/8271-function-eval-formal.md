---
id: 8271
title: "Distinguish a sloppy Function parameter named eval from an eval reference"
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
related: [7487, 8141]
assignee: "ttraenkler/codex"
---

# Function constructor formal named eval

The literal Function planner refused any identifier spelled `eval` in the
generated source. A parameter declaration alone performs no lookup or
call. A function created from non-strict text can bind that parameter even
when its caller is strict.

Allow the identifier only at the binding position of a parameter.
Continue to reject references in the body and in initializers. Keep the
separate early-error checks for strict function text and all existing
global write and callee checks.

## Verification

- Check calls and construction from strict code against Node, including
  function length and return values.
- Keep strict formals and actual eval references out of the accepted sources.
- Compare ES5 and ES2015 with identical standalone IR harnesses. The two
  ES5 cases are 15.3.2.1-11-3 and 15.3.2.1-11-4-s.
