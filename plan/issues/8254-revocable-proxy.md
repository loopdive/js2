---
id: 8254
title: "Support Proxy.revocable and revocation during trap lookup in Prepared IR"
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
related: [8039, 8071, 8253]
assignee: "ttraenkler/codex"
---

# Preserve proxy identity across revocation

Proxy.revocable previously reached the unsupported built-in caller. Reuse
ProxyCreate and bind a fresh anonymous non-constructor to each proxy. Return
two ordinary data properties in specification order. The revoker ignores its
receiver and arguments. Calling it repeatedly leaves the handler absent.

Check the marker at each layer before looking up the trap. A trap getter can
revoke its own proxy, so keep the handler for the operation already in flight.
The next operation throws TypeError. The private target still supplies the
original callable and constructor capabilities after revocation. This keeps
the target reachable until the proxy and its revoker are collected.

## Verification

- Compare with Node for a self-revoking trap getter, forwarding, independent
  pairs, repeated detached calls, typeof and construction after revocation.
- On 2026-12-21 the 56 ES2015 cases mentioning Proxy.revocable moved from
  4 to 32 passes on ab3684f3e6107 with #8253 and the revocation changes.
  All 28 gains executed on standalone IR. The dedicated directory reached
  17 of 18. The remaining tail-call test requires a foreign realm.

## Scope

This covers the proxy operations implemented by the Prepared trap walk.
Cross-realm execution, additional internal methods, recursive IsArray and
nested bound constructor checks remain separate work.
