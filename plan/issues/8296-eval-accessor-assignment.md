---
id: 8296
title: "Admit direct eval assigning accessor literals to a Script var"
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
related: [7363, 8042, 8218]
assignee: "ttraenkler/codex"
---

# Direct eval assigning an accessor literal to a Script var

A discarded direct eval can initialize a preceding Script var with an object
whose getters and setters close over the Script. Admit a single assignment
with static accessor names and simple parameters. Keep the receiver checks
and pristine eval validation. Evaluate the original text at the call site.

Reject unknown write targets, initialized destination declarations, local
or indirect calls, nested eval, computed names, additional statements and
unsupported scopes. Preserve strict Script parsing.

## Verification

Compare ES5 object literal tests with the original harness on standalone
WasmGC IR. Check strict and sloppy access to live outer bindings against
Node and verify refusal of unsupported cases during discovery.

On 2026-12-21 with 702ed062d0c6 and Test262 b363f29d3c43 the ES5
object literal group moved from 32 to 38 of 38. Six new IR passes bring
the total to 29 verified executions and nine front-end negatives.
Fourteen ES2015 lexical eval controls stayed at six passes without the
independent early-read change. Typecheck and 33 unit tests passed.
