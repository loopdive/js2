---
id: 8064
title: "Prepared realm: one \"is an object\" predicate that knows the proxy carrier"
status: ready
assignee: ttraenkler/claude
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8039]
---

# #8064 — the realm's "is an object" test and the proxy carrier

## Problem

(#8039) The proxy carrier is a struct of its own, not an ordinary object. The IR gates every site that may hold a
proxy: a site that does not answer proxies aborts by name. But the realm's own bodies test "is an object" as "an
ordinary object or a closure" (`objectTypeIdx` / `rootTypeIdx`, for example `isObject` in `json-reviver-bodies.ts`).
A proxy can reach such a body without passing a gated IR site: through a function value's call (`f.call(proxy)`), as
a callback's answer, or in a property that a realm body later reads. The body then reads the proxy as a non-object
and gives a wrong answer instead of an abort.

Known wrong answers (#8039 census, 2026-12-16, branch of main a68dffe5):
`built-ins/Error/prototype/stack/setter-proxy-wrapping-prototype.js` and
`built-ins/JSON/parse/reviver-object-delete-err.js`. Neither passed on main.

## Implementation Plan

Measured (grep on main a68dffe5, 2026-12-16, an upper bound, not every hit is an "is an object" test): 85 `ref.test`
lines naming an object or root type in 29 files under `src/runtime/wasmgc/values/`.

- Module: one realm predicate, next to the proxy carrier's rows (`proxy-realm-bodies.ts`,
  `native-realm-proxies.ts`): "is an object" = ordinary object, closure or proxy.
- Each body that tests "is an object" uses it. Where a body cannot answer a proxy, it calls the realm's named abort
  (`<operation> of a Proxy`), never a wrong answer.
- Reuse: the existing `js.object.is-proxy` row; no second carrier test.
- Programs that do not name Proxy must compile to the same binary (the proxy type is only present where the
  program holds the Proxy family).

Acceptance:

- The two files above no longer answer wrong (they pass or abort by name).
- No ES5 pass is lost.
- Code quality: one predicate, no per-body copy of the proxy test.
