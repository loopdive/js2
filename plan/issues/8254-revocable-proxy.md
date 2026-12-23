---
id: 8254
title: "Support Proxy.revocable and revocation during trap lookup in Prepared IR"
status: in-progress
created: 2026-12-21
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8039, 8071, 8253]
assignee: "ttraenkler/session-f"
depends_on: [8602]
loc-budget-allow:
  # 2026-12-23 (#8254): +2 lines, the catalog row of the revocation functions' algorithm and the mark of `revocable` as native. The catalog is the one table
  # of the realm's rows.
  - src/runtime/contracts/native-realm-catalog.ts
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

## Implementation Plan (2026-12-23, on top of #8602)

PR 8386 holds the first version, by the codex lane. This branch contains its commit and carries on, because the call and
construction of a proxy were rebuilt in #8602 since.

- Kept from it: `dynamic-proxy-revocable.ts`, `anonymousBuiltin` (shared with the promise functions), the handler slot as
  the revocation mark, the saved handler of a running operation.
- Dropped: its bound-function arm of IsConstructor (main has one that follows nested bindings).
- `unlessRevoked` (`dynamic-proxy.ts`) is the one ValidateNonRevokedProxy. The trap walk asks it, and IsArray does for
  each proxy on the way (`liveProxyBase`), so `Array.isArray`, `concat` and `slice` throw for a revoked proxy.
- `Proxy.revocable` read as a value and called later answers too: one row of `FAMILY_PROTOTYPE_METHODS`.
- Acceptance: programs compared with node for each internal method on a revoked proxy; no lost pass in the test262 files
  that name `Proxy.revocable`; one check of revocation in the source.

## Scope

This covers the proxy operations implemented by the Prepared trap walk.
Cross-realm execution and additional internal methods remain separate work.
