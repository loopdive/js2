---
id: 8294
title: "Preserve RegExp methods on primitive receivers and as detached values"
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
related: [7354, 7557, 7934]
assignee: "ttraenkler/codex"
---

# Preserve RegExp method calls on primitive receivers

A method installed on Object.prototype is visible on a boolean, string or
number. The Prepared path rejected these calls before resolving the property.
Use the normal dynamic member call for exec and test, preserving the original
receiver, the current property and argument order. A borrowed built-in must
check its own receiver, while a replacement or getter may do arbitrary work.

When a script reads a method as a value, retain its callable identity if the
realm holds the RegExp family. Detached calls must perform the same receiver
check as an invocation through an explicit property access.

## Verification

Compare ES5 and ES2015 RegExp exec and test cases on the standalone IR path.
Compare strict receiver identity, getter ordering, method replacement and
detached calls against Node.

On 2026-12-21 with 702ed062d0c6 and Test262 b363f29d3c43, ES5 went from
91 to 97 of 99 and ES2015 stayed at 20 of 21. All 117 passes executed
through verified standalone IR. The receiver subset passed 20 of 20,
including two detached calls. No original passes were lost.
