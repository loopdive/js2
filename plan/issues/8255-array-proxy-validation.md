---
id: 8255
title: "Validate proxy layers in IsArray and reject revoked array receivers"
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
related: [8039, 8253, 8254]
assignee: "ttraenkler/codex"
---

# Separate IsArray from checks for callable and constructible values

Array.isArray must follow the target of each proxy without observing traps.
A revoked layer throws TypeError even if another proxy hides it. In contrast,
typeof still reports a callable proxy as a function. ArrayBuffer.isView
checks the wrapper itself and returns false even after revocation.

For array methods that begin by reading length or by calling IsArray after
ToObject, reject a revoked receiver before reading user properties or calling
callbacks. Preserve the existing refusal for unsupported live receivers.

## Verification

- Compare active and revoked nested proxies with Node, including callable
  targets, trap side effects, typed array views and revoked array receivers.
- On 2026-12-21, six of the 17 ES2015 array proxy cases moved from failure to
  verified standalone IR execution relative to 3eed9cf391c31. These cover
  both Array.isArray cases and revoked receivers of map, filter, slice and
  concat. Live proxy species construction and spreadable arguments still
  need their own internal method dispatch.
