---
id: 8158
title: "Prepared IR path: the Proxy traps the Object statics and Reflect run (getPrototypeOf, isExtensible, preventExtensions, getOwnPropertyDescriptor) and forwarding through proxy targets (§10.5)"
status: done
assignee: ttraenkler/claude-ir-proxy-remaining-traps
created: 2026-12-18
updated: 2026-12-19
completed: 2026-12-19
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8039, 8064, 7979]
---

# #8158 — the remaining Proxy traps on the Prepared path (first slice)

## Problem

#8039 answered a proxy's [[Get]], [[Set]], [[HasProperty]] and [[Delete]]. Every other operation on a proxy is the
named run-time abort `call of a Proxy`, and a trap that is `undefined` on a proxy whose target is itself a proxy is the
abort `a Proxy whose target is a Proxy`. Census of main 8fabe15 (`/home/user/lanes/w13/s15-base.jsonl`, 1,200-file
ES2015 sample): 53 not-passing Proxy files stop at `call of a Proxy`, `a Proxy of a callable target` or
`dyn.instanceof of a Proxy`.

## Implementation Plan

Measured before coding (main bedad052d, `/home/user/wt-base`, census `--harness real --jobs 1`): the 283-file subset
of the ES2015 list, every `built-ins/Proxy/` file but the `*-realm.js` variants plus the 10 `built-ins/Reflect/` files
that build a proxy, passes 70. By directory, the not-passing files stop at: `call of a Proxy` (getOwnPropertyDescriptor
16, defineProperty 15, ownKeys ~25, getPrototypeOf / isExtensible / preventExtensions ~35 together), `a Proxy of a
callable target` (apply 10, construct 14), `a Proxy whose target is a Proxy` (one or two `trap-is-*-target-is-proxy`
files per directory), and `Proxy.revocable` (the realm's built-in it cannot call, one file per directory).

Order by yield and by the cost of each mechanism: the four internal methods whose sites already exist and need no new
realm row first (getPrototypeOf, isExtensible, preventExtensions, getOwnPropertyDescriptor), with the forwarding walk
that every trap shares. defineProperty needs a realm row for ToPropertyDescriptor → FromPropertyDescriptor of a
partial descriptor, ownKeys a checked list loop, apply/construct a callable proxy kind: next slices.

Target structure:

- `src/shared/contracts/proxy.ts`: `OBJECT_TRAPS`, the traps of the internal methods the `Object` statics and Reflect
  run, named as the statics; `PROXY_TRAPS` is the four member traps and these.
- `src/ir/program/dynamic-proxy.ts`: `internalMethod` stays the one skeleton of every trap, now after
  `forwardingWalk`: a loop over a slot that moves from a proxy whose trap is `undefined` or `null` to its target, until a
  proxy with a trap or a target that is no proxy (§10.5.x steps 6-7 for a proxy target). The four new traps are rows
  of `OBJECT_TRAP_METHODS` in the shape of the existing four (`trap`, `resultType`, `operands`, `called`, `forward`).
  The invariant TypeError is one helper (`invariant`), which `checkTarget` now uses too; the target's own descriptor
  read is one helper (`ownDescriptor`), which `checkTarget` and getOwnPropertyDescriptor's forward share.
  IsCompatiblePropertyDescriptor is the realm's own ValidateAndApplyPropertyDescriptor (`compatible`: the define on a
  new object holding the target's property, as extensible as the target), and ToPropertyDescriptor +
  CompletePropertyDescriptor of the trap's answer is the realm's define on a new object read back, so no descriptor
  logic is written twice.
- `src/ir/program/dynamic-object-statics.ts`: `byProxy` (the dispatch of a site that answers a proxy, which
  `unlessProxy` and `hasProperty` now share) and `withProxies` (the same where the program holds proxies);
  `objectStatic` answers a proxy first argument of a static named in `OBJECT_TRAPS` through `ProxyArms.internal`
  (`proxyStatic`: the static's answer from the internal method's) and runs `ordinaryObjectStatic` otherwise.
- `src/ir/program/dynamic-member-access.ts`: `ProxyArms.internal`, one parameterised entry by trap.
- `src/ir/program/dynamic-reflect.ts`: Reflect.preventExtensions dispatches by `withProxies`; Reflect's
  getPrototypeOf, isExtensible and getOwnPropertyDescriptor reach a proxy through `objectStatic` (`onTarget` reads
  `PROXY_TRAPS`).

Acceptance:

- Correctness: `tests/issue-8158-ir-proxy-remaining-traps.test.ts` agrees with node on the four traps (arguments,
  `this`, answers, call order, TypeErrors of every invariant), on forwarding through a proxy chain, and the refusals
  below abort by name. `tests/issue-8039-prepared-proxy.test.ts` still passes.
- No ES5 pass lost on the 1,200-file guard; the 805 Prepared proving programs (none names Proxy) compile to the same
  bytes.
- Code quality: one internal-method skeleton for eight traps, one dispatch entry, one invariant helper; no
  descriptor validation written in the IR; no function over budget.

## Result

Census `--harness real --jobs 1`, 2026-12-18/19. Base is main bedad052d (`/home/user/wt-base`), branch is this change.

| set | files | base pass | branch pass | pass → not-pass |
| --- | ---: | ---: | ---: | ---: |
| `built-ins/Proxy/getPrototypeOf` | 18 | 0 | 15 | 0 |
| `built-ins/Proxy/isExtensible` | 11 | 0 | 10 | 0 |
| `built-ins/Proxy/preventExtensions` | 11 | 0 | 9 | 0 |
| `built-ins/Proxy/getOwnPropertyDescriptor` | 19 | 0 | 13 | 0 |
| `built-ins/Proxy/deleteProperty` | 16 | 12 | 14 | 0 |
| `built-ins/Reflect/*/return-abrupt-from-result.js` and co. | 10 | 2 | 7 | 0 |
| rest of `built-ins/Proxy/` (non-realm) | 198 | 56 | 56 | 0 |
| **subset total** | **283** | **70** | **124** | **0** |

ES5 guard: the 1,200-file ES5 sample on the final code against its census on main 8fabe15 (991 pass): 991 pass,
0 pass → not-pass, 0 won. Byte identity: `scripts/prepared-byte-identity.mts` on base and branch, 805 of 805 proving
programs (none names Proxy) identical.

Refused by name (run-time abort), unchanged or new:

- a trap whose invariant check needs the internal method of a target that is itself a proxy:
  `a Proxy whose target is a Proxy` (the check would recurse), at the step where the check first reads the target,
  so an answer the spec never checks (`has` → true, `deleteProperty` → false, a non-object from `getPrototypeOf`)
  is answered; forwarding through such a target is answered;
- a handler that is a proxy: `a Proxy whose handler is a Proxy`;
- a getOwnPropertyDescriptor trap that answers a proxy: the chains' `call of a Proxy` (its ToPropertyDescriptor
  would read the proxy as an ordinary object);
- Object.defineProperty / Reflect.defineProperty, Object.keys / getOwnPropertyNames / Reflect.ownKeys,
  Object.setPrototypeOf, freeze / seal / isFrozen / isSealed, `instanceof` of a proxy: `call of a Proxy` /
  `dyn.instanceof of a Proxy`;
- a callable target, `Proxy.revocable`: as in #8039.

Next slices, in measured order: defineProperty (16 + Reflect; needs a realm row for a partial
FromPropertyDescriptor(ToPropertyDescriptor(attributes))), ownKeys (25; CreateListFromArrayLike and the key-set
invariants, then Object.keys through [[GetOwnProperty]]), apply/construct (29; a callable proxy kind),
Proxy.revocable (~20), `instanceof` through [[GetPrototypeOf]] (2).

Follow-up, code size: in a program that holds a proxy, every static site of a trapped internal method inlines the
whole trap machinery (forwarding walk, trap call, invariant checks). `.tmp/rv/size2.mts`, 2026-12-19, binary bytes
of `var p = new Proxy({}, {}); var o = {};` plus the sites (base main bedad052d → branch): no site 25,948 → 25,948;
one `Object.getPrototypeOf(o)` 26,778 → 28,989; two 26,943 → 29,548 (+559 per further site, base +165); one
`Object.getOwnPropertyDescriptor(o, "x")` 27,867 → 31,213; three 28,255 → 33,134 (+961 per further site, base
+194). A program without a proxy is unchanged. One shared function per trap would need the legalization to emit
program-level helper functions, which it does not do today: a follow-up issue, not this slice
([#8171](8171-ir-proxy-trap-program-helpers.md)).

Adversarial review (fresh context, FIX-FIRST), resolved here: getOwnPropertyDescriptor read the target's own
property and IsExtensible(target) after ToPropertyDescriptor ran the answer's getters (§10.5.5 steps 10 and 12 come
first); the target-is-a-proxy abort fired after every trap call; preventExtensions re-implemented
`booleanTrapResult`; the is-extensible branching of `whereLocked` and `reportedAbsent` and the `undefined` test of
`current` were written twice; the trap operands were untyped (non-null assertions).

Tests: `tests/issue-8158-ir-proxy-remaining-traps.test.ts`, 5 cases, all pass.
