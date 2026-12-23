---
id: 8236
title: "Throw SyntaxError at sloppy eval sites that collide with Script lexical bindings"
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
related: [7363, 8134, 8235]
assignee: "ttraenkler/codex"
---

# Reject conflicting eval declarations at the call

A sloppy eval in global Script code cannot publish an ordinary var or function over an existing Script lexical declaration. The previous declaration path refused the program, so a surrounding catch could not observe the SyntaxError.

Use the Script lexical names and ordinary VarDeclaredNames to prove the conflict. Keep the Script binding live, omit the rejected dynamic source, and raise the existing SyntaxError at the call before evaluating any of its body. Strict eval, function activations, modules and Annex B block functions do not use this proof. Existing callee identity checks still apply.

## Validation

- Move the old enclosing-lexical refusal into the Node agreement suite. Exercise direct and indirect eval, untouched side effects, binding patterns, strictness, modules and block functions.
- On 375e81ce7da04 with #8319 at a56863086f73d, compare all 27 selected eval var-env cases on Test262 b363f29d3c43. One prior pass remains and var-env-global-lex-non-strict.js gains a verified ES2015 IR pass. The other 25 verdicts stay unchanged. #8319 supplies observation of uncaught error kinds, while the caught-error tests work independently.
