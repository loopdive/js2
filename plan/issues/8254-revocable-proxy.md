---
id: 8254
title: "Support Proxy.revocable and revocation during trap lookup in Prepared IR"
status: done
completed: 2026-12-23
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

## Result (2026-12-23, base a5d2dd89, standalone, `TEST262_COMPILER_PATH=ir`)

The 59 test262 files that name revocation and all of `Array.prototype.concat` (125 files): 54 → 91 pass, none lost.
`new Proxy({ a: 1 }, {})` grows from 100,988 to 102,628 bytes.

A reviewer without the author's conclusion ran about 145 programs against node and found two silent wrong answers, both
fixed: `concat` asked IsArray before it read `@@isConcatSpreadable`, whose read may revoke the proxy, and `new` missed a
proxy revoked while its `prototype` is read. Left open, each an abort: `Reflect.ownKeys`, `Reflect.setPrototypeOf`,
`splice` and `JSON.stringify` of a proxy. Older than this change: a proxy that a `JSON.parse` reviver puts into the holder
is not walked, and a proxy is no newTarget of an ordinary constructor (#8645).

On top of #8602's second head (4d90e220) also: `Object.prototype.toString` of a revoked proxy throws through the same
`liveProxyBase`, and so does a class whose heritage is one, where a live proxy of a constructor stays an abort.

## Scope

This covers the proxy operations implemented by the Prepared trap walk.
Cross-realm execution and additional internal methods remain separate work.

**With main 837d79f8 (2026-12-23).** The check of a proxy revoked while its `prototype` is read moved into #8652's `prototypeReader`;
`proxyBase` in `proxy-target-checks.ts` takes the step that peels a layer; the revoke body writes with the neutral `record.set`.
