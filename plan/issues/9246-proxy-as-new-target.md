---
id: 9246
title: "Prepared path: Reflect.construct with a proxy as newTarget"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2021
goal: ir-full-coverage
sprint: current
related: [7979, 8039, 8593, 8602]
---

# #9246 — A proxy as newTarget

## Problem

`Reflect.construct(target, list, newTarget)` with a proxy as newTarget worked only where the target was a proxy too. For
any other target IsConstructor of newTarget took the proxy for the end of a bound function and ended at the run-time
abort ("[[Construct]] of a bound proxy"). `AggregateError/newtarget-proto-{custom,fallback}.js` (ES2021) failed so.

## Implementation Plan

- `src/ir/program/dynamic-reflect.ts`: `constructOrdinary` checks newTarget with `whereBaseConstructs`, the check that a
  proxy target's construction asks, and reads the prototype with its `prototypeReader`. It replaces `reflectConstruct`
  of `dynamic-function-operations.ts`, whose one caller it was.
- `dynamic-builtin-construction.ts` reads newTarget's `prototype` with the same reader.
- `prototypeReader` and `whereBaseConstructs` tell by the value's kinds whether a proxy can come, so a program without
  proxies keeps its bytes.

Acceptance criteria: the two files pass; the 805 programs keep their bytes; one check and one reader for newTarget.

## Result

Both files pass. Open: a proxy without a `construct` trap over a built-in constructor
(`Proxy/construct/trap-is-missing-target-is-proxy.js`) still ends at the run-time abort.

Tests: `tests/issue-9246-proxy-new-target.test.ts`.
