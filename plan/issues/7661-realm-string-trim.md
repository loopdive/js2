---
id: 7661
title: "Call String.prototype.trim by its realm identity"
status: done
created: 2026-11-28
completed: 2026-11-28
priority: high
feasibility: medium
task_type: implementation
goal: ir-full-coverage
es_edition: ES5
related: [7517, 7561, 7659]
---

A direct method call reads the receiver's current property before evaluating its arguments. Run TrimString when the value read is the realm's String.prototype.trim singleton. Its receiver undergoes the program's ordinary string conversion. The WasmGC operation flattens the primitive string and returns a UTF-16 view using the same whitespace bounds as the numeric parsers. Replacements use the ordinary call path.
