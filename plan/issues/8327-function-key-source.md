---
id: 8327
title: "Preserve JavaScript function source for computed function keys"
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
related: [8159, 7354, 7777]
assignee: "ttraenkler/codex"
---

# Preserve source text for function expressions, declarations and arrow functions

On main 1aec7901c6d8 all 12 ES2015 cases that directly create functions in computed class keys are refused. Assigning the closure to the enclosing initializer and routing String through the function carrier exposes a second failure. OrdinaryToPrimitive cannot recover the source when it reaches the default function conversion.

Store exact JavaScript text in an immutable private WasmGC field. Check the carrier before reading it and use the original conversion order so user methods and exceptions take precedence. Keep the existing refusal for complex key scopes and async functions. Decline a class-only file without a startup unit. Do not invent text for a bound function or expose typed syntax to JavaScript.

## Verification

Compare standalone WasmGC IR on the same Test262 revision b363f29d3c43. Check direct class keys, object literal keys, preserved whitespace and comments, overwritten conversion methods, exceptions, deletion, loose equality and ordering.

On main 1aec7901c6d8 the 150-file selection rose from 101 to 114 passes (ES5 0 to 3 of 16, ES2015 101 to 111 of 134). Every new pass ran on verified IR and no pass was lost. All 53 focused tests passed. The separate realm inventory test has the same four stale entries on both builds.

Including unmodified JavaScript function declarations with bodies recovers four further ES5 files in RegExp and String conversion, reaching 118/150 (7/16 ES5 and 111/134 ES2015) without losses. The root override fixture now compares the result with Node. The fallback test uses a bound function without source text.
