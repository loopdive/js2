---
id: 8258
title: "Follow bound constructor chains for new and Reflect.construct"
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
related: [7560, 7927, 7979]
assignee: "ttraenkler/codex"
---

# Nested bound construction

The standalone Prepared path stopped at the second binding for new and
the first one for Reflect.construct. IsConstructor also aborted on a
bound newTarget before a valid call could reach its source constructor.

## Implementation

- Follow immutable binding records until the target is unbound. The
  IsConstructor walk reads no user properties or argument list elements.
- For construction, prepend each binding's arguments, skipping the
  target and bound receiver. Replace newTarget at a layer only if it is
  that wrapper. The underlying source constructor supplies the normal
  prototype, receiver and object-return behavior.
- Keep existing explicit limits on built-in construction through bound
  targets and distinct observable newTarget values.

## Verification

- Standalone IR, 2026-12-21, base ab3684f3e6107. All four ES2015
  Function.prototype.bind instance-construct-newtarget files failed on
  the base and passed with the chain walk.
- Compare nested bound arguments, prototype identity and invalid
  constructors before argument list access with Node.
