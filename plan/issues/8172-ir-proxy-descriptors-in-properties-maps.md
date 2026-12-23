---
id: 8172
title: "Prepared IR path: a proxy as a descriptor in Object.defineProperties / Object.create properties maps is read as an ordinary object (silent wrong answer)"
status: backlog
assignee: ttraenkler/claude-es2015-w14
created: 2026-12-19
updated: 2026-12-19
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [8166, 8158]
---

# #8172 — proxy descriptors in a properties map

## Problem

ObjectDefineProperties (§20.1.2.3.1) runs ToPropertyDescriptor over each value of the properties map. The realm's
ToPropertyDescriptor reads an ordinary object's fields, so a proxy there is read wrongly instead of through its
`has`/`get` traps. Probe (`.tmp/fix8166/q5.js`–`q7.js`, the review's `run.mts`, 2026-12-19, main ab39d8638 and the
#8166 branch alike):

| program | node | Prepared path |
| --- | --- | --- |
| `Object.defineProperties({}, { a: new Proxy({ value: 1 }, {}) }).a` | `1` | throws (wrong answer) |
| `Object.create(null, { a: new Proxy({ value: 1 }, {}) }).a` | `1` | throws (wrong answer) |
| `Object.defineProperties({}, new Proxy({ a: { value: 1 } }, {})).a` | `1` | unnamed `unreachable` |

#8166 made the single-descriptor case (`Object.defineProperty(o, k, proxy)`) the named run-time abort
`ToPropertyDescriptor of a Proxy`; Reflect.defineProperty already aborted (`call of a Proxy`).

## Direction

First make each case a named run-time abort (the map's values may be proxies: the program holds the family), then
answer it through the proxy's [[HasProperty]]/[[Get]] traps once ToPropertyDescriptor can run over a proxy, and the
map itself through [[OwnPropertyKeys]] (the ownKeys slice after #8166).
