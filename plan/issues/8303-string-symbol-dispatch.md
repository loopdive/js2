---
id: 8303
title: "Respect custom match and search methods in standalone String calls"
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
related: [7739, 8293, 8302]
assignee: "ttraenkler/codex"
---

# Dispatch String match and search through the current symbol method

Programs that can name Symbol previously refused both String calls. For
object patterns, look up the method once before converting the receiver.
Pass the original receiver to the method. Primitive patterns skip this
lookup. When the method is null or undefined, convert the subject, construct
the RegExp and read its method after the observable conversions. Preserve
the existing refusal for unresolved key paths and unsupported patterns.

## Verification

On 2026-12-21, compare against e33668b29315 with Test262 b363f29d3c43.
In the 87 ES5 and ES2015 String match and search cases, ES5 stayed at
64/66 and ES2015 improved from 4/21 to 16/21. All 80 passes used verified
standalone IR. No passing file was lost. Three search initializers, two
BigInt literals and two ES5 compile refusals remain separate work.

The Node controls cover a getter, receiver identity, a prototype change
during conversion, a non-callable method and a regular expression using
the default matcher. They and the 25 catalog controls passed.
