---
id: 8287
title: "Dispatch saved Symbol.species getters in standalone IR"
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
related: [8108, 8157]
assignee: "ttraenkler/codex"
---

# Call saved species getters

The realm already returns the receiver for a property read through the species getter. A getter obtained from a descriptor and called separately missed the native getter dispatch. Include the getter identities of the held constructor families when Symbol and descriptor reads are present. Resolve the abstract TypedArray owner through the typed array family. The kernel applies the original getter to the actual receiver.

## Validation

2026-12-21, main 5c4eaaf2ff97, Test262 b363f29d3c43. Matched 29 ES2015 Symbol.species files. Standalone IR passes rise from 16 to 23, one additional verified pass for each of Array, ArrayBuffer, Map, Promise, RegExp, Set and TypedArray. The six remaining descriptor cases are unchanged. Compare saved getter calls on object, null and number receivers including ignored arguments with Node.
