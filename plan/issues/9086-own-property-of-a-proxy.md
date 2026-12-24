---
id: 9086
title: "IR: `Object.hasOwn`, `hasOwnProperty` and `propertyIsEnumerable` of a proxy"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: proxy
es_edition: ES2015
goal: ir-only
sprint: current
related: [8039, 8158, 8676, 8802, 9038]
---

# #9086 — Whether a proxy owns a property

## Problem

```js
const tracked = new Proxy(function () {}, {});
Object.hasOwn(tracked, "length");           // stopped at run time: "call of a Proxy"
Object.prototype.hasOwnProperty.call(tracked, "length"); // the same
```

Node's own `test-assert-calltracker-calls.js` stops there. `Object.getOwnPropertyDescriptor` and `Object.keys` of a proxy
run its traps since #8158 and #8676.

## Implementation Plan

- `proxyOwnsProperty` in `src/ir/program/proxy-key-lists.ts`, beside `proxyDescriptor`, with which it shares the call of the
  internal method (`ProxyArms.internal`): "found" or, for `propertyIsEnumerable`, the descriptor's flag.
- `Object.hasOwn` becomes one more static of `PROXY_ANSWERS`; `ownProperty` in `builtin-method-algorithms.ts` dispatches with
  `withProxies`, as the statics do. Other kinds are answered by `ownPropertyOfKind` as before.

## Acceptance criteria

- The three methods run the trap `getOwnPropertyDescriptor` once for each question, through a chain of proxies too, and
  throw for a revoked proxy.
- A program without a proxy is byte-identical.
- Quality: one arm for both sites; no new test of what a proxy is.

## Result

2026-12-24, on main `49481f2a5`: `tests/issue-9086-own-property-of-a-proxy.test.ts` agrees with Node. All 805 programs of
`scripts/prepared-byte-identity.mts` are byte-identical to main.
