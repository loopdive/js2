---
id: 8278
title: "Run observable RegExp splitters in standalone IR"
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
related: [7369, 7826, 8234]
assignee: "ttraenkler/codex"
---

# Preserve the observable splitter

A species constructor can retain the matcher or return another object. A private matcher cannot reproduce its getters, setters, callbacks or final cursor.

- Read and stringify flags after species validation. Append the sticky flag only if missing. Construct before converting the limit.
- Reuse RegExpExec and Unicode cursor advancement. Read exec on every attempt, perform strict lastIndex writes and clamp successful cursor reads to the subject length.
- Define own output elements and stop before reading length or a capture beyond the limit. Empty input runs exec without a cursor write.
- Include the Array family for the symbol method even without an explicit array literal. The result must support join.

## Checks

Standalone IR, Test262 b363f29d3c43, 2026-12-21. Compare d55e0f0b4a94e with #8318 and plan #8234 against the same source plus this change. The 61-file split and symbol selection covers ES5 and ES2015. ES5 stays at 2/3 and ES2015 moves from 28 to 46/58. All 48 passes use verified IR. Both runs still report failures.

The four new Node comparisons cover construction order, a wrapping limit, Unicode advancement, callback replacement, capture getters, a retained native matcher, invalid results and strict assignment failure. They also check deliberately wrong answers. The three split and match suites pass 11/11.

This leaves default-species receivers with a changed protocol, cross-realm construction and other unsupported inputs open. No changes to the harness or Test262.
