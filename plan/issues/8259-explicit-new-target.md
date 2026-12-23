---
id: 8259
title: "Pass the explicit newTarget independently of the called constructor"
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
related: [7844, 7979, 8258]
assignee: "ttraenkler/codex"
---

# Separate the callee and the value of new.target

A source constructor can observe a different function as new.target
through Reflect.construct. The old invocation record had only the
callee, so the Prepared path refused this case even after #8258
resolved the constructor chain.

Publish the callee and effective newTarget together. The callee still
guards consumption by identity. Its entry returns the saved newTarget
on a match and undefined otherwise. Clear both references after a take
and on exceptional dispatch. Keep the existing restriction on observing
new.target across super calls.

## Verification

- Compare explicit and omitted newTarget, bound targets, subsequent
  ordinary calls and throwing constructors with Node.
- Check both clears on the dispatcher's exceptional exit.
- On 2026-12-21 the ES2015 value-via-reflect-construct test failed on
  2bc6de3b7b590 and passed with the two-value protocol in standalone IR.
