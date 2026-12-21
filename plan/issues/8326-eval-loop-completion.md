---
id: 8326
title: "Return iteration completion values from literal eval"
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
related: [8284, 8042, 7363]
assignee: "ttraenkler/codex"
---

# Preserve iteration completion in literal eval

A loop starts with undefined. Its body can replace that value on each iteration. A bare break or continue preserves the value already computed, even across nested blocks. Prefix statements and loop headers have effects but do not supply the result.

Reuse the switch completion slot from #8284 and record only the selected expression statements. For simple assignment statements, expose the matching Script var to both units through shared property storage. Verify the bound target during preflight. This does not introduce a new global declaration. Keep the existing refusal for unproven targets, nested writes and unsupported control flow.

## Validation

2026-12-21, main 1aec7901c6d8 with #8360, Test262 b363f29d3c43. Among 76 ES5 and ES2015 files containing literal eval and a loop on the same line, ES5 rose from 21 to 25 of 42 and ES2015 from 10 to 14 of 34. All eight additions executed through standalone WasmGC IR. The 39 Prepared tests cover switch and loop values, direct and indirect eval, repeated writes preflight refusals and inherited strict directives at the chunk boundary. Both boundary probes failed before keeping the final statement in the builder that owns the completion slot.
