---
id: 8229
title: "Give Prepared class methods and constructors an arguments frame"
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
related: [7717, 7844, 7926, 7961]
assignee: "ttraenkler/codex"
---

## Problem

The Prepared class selector rejects all arguments uses. Ordinary methods
and constructors need the incoming count and surplus values before defaults
or nested calls can replace them. Class parameters never alias the strict
arguments object.

## Implementation

Use the existing entry frame for length and indexed access in synchronous
non-generator class methods and constructors. Advertise the entry demand
to the dispatcher. Preserve refusal for escaping objects, accessors,
generators and shapes the frame cannot represent.

## Validation

Compare static and instance methods, constructor calls through super,
surplus arguments, omitted defaults and strict parameter writes with Node.
Exercise the eight ES2015 ordinary method cases and the class arguments
access case on the standalone IR lane. The two constructor cases passing
the full arguments object to another binding remain outside this change.
