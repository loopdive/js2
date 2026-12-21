---
id: 8302
title: "Expose RegExp.prototype[Symbol.match] to standalone Prepared IR"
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
related: [7739, 8293, 8295]
assignee: "ttraenkler/codex"
---

# Make the RegExp match method available through its well-known symbol

The string matcher already performs the global match loop. Expose the
corresponding realm method with a stable callable identity and append the
selector without renumbering existing methods. Validate the receiver before
converting the subject. Share the live flags lookup and RegExpExec dispatch
so a custom exec can replace itself and empty Unicode matches make progress.

## Verification

On 2026-12-21, compare against dc3144298d18 with Test262 b363f29d3c43.
Across the same 283 files, ES5 stays at 155/165 and ES2015 rises from
47/118 to 98/118. All 253 passes executed on the verified standalone IR
path. No passing file was lost. The 51 gains are all in Symbol.match.
Two of its 53 cases still refuse dynamic flows into a valueOf initializer
on this branch. Track ordinary literal storage separately in plan 8295.

Compare observable effects with Node for changing exec, Unicode advancement,
result identity, invalid results and an abrupt lastIndex setter. All 33
focused unit and catalog checks pass.
