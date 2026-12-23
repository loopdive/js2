---
id: 8281
title: "Reject return outside a function in a literal eval Script"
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
related: [7363, 8134]
assignee: "ttraenkler/codex"
---

# Return statements in eval source

Even when eval runs in a function, its text is parsed as a Script. A return outside a function in that text must raise SyntaxError before executing the body. The TypeScript parser can accept the return and leave the error to semantic diagnostics, which are disabled for Test262.

Use the existing Script-only early error check for diagnostic-free, unambiguous parses in the literal eval rejection proof. Preserve valid returns inside functions and accessors. Keep the legacy fold and Function constructor untouched.

## Validation

On 346804e9cb99b, 2026-12-21, direct and indirect parse-failure-5.js move the ES5 eval-code subset from 22 to 24 of 58 verified IR passes. ES2015 controls stay at 25 of 85. Test unreachable returns, a class static block, exception precedence, a deliberately wrong assertion, nested functions and a sloppy await identifier. No Test262 or harness changes.
