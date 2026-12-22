---
id: 8288
title: "Recognize deleted configurable constructor symbols in standalone IR"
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
related: [8108, 8287]
assignee: "ttraenkler/codex"
---

# Recognize deleted constructor symbols

On an identity-only builtin, an absent property may have been omitted when creating the realm. A configurable symbol explicitly seeded on that exact singleton is different. If the own lookup misses, deletion is observable. Include callable owners in that proof and compare the exposed function identity. Retain the refusal for unrelated unknown properties.

## Validation

2026-12-21, main 5c4eaaf2ff97, Test262 b363f29d3c43. Matched all 29 ES2015 Symbol.species files. Standalone IR passes rise from 16 to 22 with six verified gains and no other status changes. The seven saved getter cases are covered separately in #8287. Compare deletion, descriptor absence and restoration for all seven constructors with Node.
