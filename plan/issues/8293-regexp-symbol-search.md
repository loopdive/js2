---
id: 8293
title: "Expose RegExp.prototype[Symbol.search] to standalone Prepared IR"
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
related: [7739, 7826, 8234]
assignee: "ttraenkler/codex"
---

# Expose the RegExp search method through its well-known symbol

The string search algorithm already knew how to preserve lastIndex, but an
explicit read of RegExp.prototype[Symbol.search] was unavailable. Add the
symbol property, its stable callable identity and its demand in the standalone
realm. Append the selector so existing numeric identities remain unchanged.

Validate the receiver before coercing the subject. Share the existing
RegExpExec dispatch and SameValue-based lastIndex protocol. An overridden
exec may return an object with an observable index getter. Restore lastIndex
before that getter, but do not perform restoration after an abrupt completion.

## Verification

- Compare all 23 ES2015 symbol search cases and related ES5 and ES2015
  string search, RegExp exec and test cases with the same split-enabled base.
- Compare observable effects with Node, including negative zero, a throwing
  exec, a primitive receiver and a computed result index.

On 2026-12-21, comparing 1546f566d30d plus bdb530398108 with this change,
ES5 stayed at 120/128 and ES2015 rose from 22/55 to 45/55. All 165 passes
executed on the verified IR path. No previously passing file was lost.
