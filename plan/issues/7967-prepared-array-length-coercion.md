---
id: 7967
title: "Convert primitive strings in Prepared ArraySetLength"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
goal: ir-full-coverage
related: [7354, 7720]
sprint: current
---

# Convert primitive strings in Prepared ArraySetLength

On upstream main `4beff380f13d`, 30 ES5 originals reached the array descriptor
implementation and trapped on a string or an object length. The manifest consists
of Object.defineProperty 15.2.3.6-4-137 through -151 and Object.defineProperties
15.2.3.7-6-a-133 through -147.

## Implementation

When the realm recognizes its native String carrier, convert it with the existing
numeric unboxer and its bound StringToNumber scanner. A primitive string has no
observable coercion hooks, so the existing integer validation can check both
ArraySetLength numeric results from the same conversion. This preserves range
checking, normalization of negative zero, shrinking and descriptor application.

An object may run JavaScript twice, change its conversion method, or redefine
the array's length between calls. It still reaches the existing unsupported arm.
The object experiment remains local for further review of protocol evidence and
global bindings.
