---
id: 8257
title: "Retain wrapper constructors as callable targets of inherited bind"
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
related: [7560, 7927, 8142]
assignee: "ttraenkler/codex"
---

# Inherited bind on wrapper constructors

The partial constructor catalog rejected reading bind. Allow lookup to
continue past a missing own property only for the three wrappers whose
held call algorithms exist. Use the complete catalog to prove absence
and look up the inherited method normally, including replacements.

Binding retains its target. Record that use in the same inventory as a
wrapper constructor escaping through a variable so that a later call
uses the correct conversion and argument count.

## Verification

- Against ab3684f3e6107 on 2026-12-21 the ES5 step 2 selection went from
  9/16 to 12/16 in standalone IR. The gains were Number, String and Boolean.
- Compare bound arguments, missing versus explicit undefined, and an
  overridden Function.prototype.bind observing its receiver with Node.
- Keep the existing limits for Object, Array and Date. Construction via
  a bound built-in still reaches the explicit #7927 unsupported path.
