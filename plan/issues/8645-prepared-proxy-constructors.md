---
id: 8645
title: "A proxy of a constructor is a constructor wherever a built-in constructs, on the Prepared path"
status: blocked
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [8039, 8589, 8593, 8602, 8629]
depends_on: [8593, 8602]
# 2026-12-22: the merge of 8593 and 8602 with their bases brings programObjects to 301 lines; issue 8643 takes a part
# out of it. This change adds no line there. To be removed when 8643 is merged in.
func-budget-allow:
  - src/ir/objects/source-plain-objects.ts::programObjects
---
# A proxy of a constructor is a constructor wherever a built-in constructs

## Problem

Issue 8602 made a proxy callable below every site. [[Construct]] did not follow: `new P()` and `Reflect.construct(P, …)`
split on the proxy at their site, and everything else asks `whereConstructor`, which takes only a function. So a proxy of a
constructor counts as none. Measured on 91bd0081 (8602) and on main 7ae81cbb, 2026-12-22, each a wrong answer (a TypeError):

| Program, `P = new Proxy(C, {})` | Where |
| --- | --- |
| `Reflect.construct(F, [], P)`, also with a `get` trap for `prototype`, also with `F` a built-in | newTarget |
| `u.constructor = P` or its `@@species`, then `u.slice()`, `map`, `subarray` | TypedArraySpeciesCreate |
| `Uint8Array.of.call(P, 1)`, `Uint8Array.from.call(P, [1])` | TypedArrayCreate |
| `Promise.resolve.call(P, 1)` | NewPromiseCapability |

Found by Session G's sweep of callable proxies and by the front-end lane.

## Implementation Plan

One shared function, `Construct(target, list, newTarget)` (§7.3.15), for any target and any newTarget, lifted by the mechanism
of issues 7777, 8455 and 8585 (`shared-function.ts`, `objects/shared-functions.ts`). Its body is `Reflect.construct`'s
algorithm after the operand checks: a proxy's `construct` trap (`proxyConstruct`), a source function (`ordinaryConstruct`), a
bound function, a built-in (`constructBuiltin`, issue 8593).

**Why shared and not a builder.** The algorithm is recursive: a proxy's target may be a TypedArray constructor, whose
construction reads a species, which may be a proxy. Written at the sites, `dynamic-typed-array-species.ts` would import the
module that imports it. A call by symbol has no such cycle and is written once per program. It is also what issue 8629 asks
for (`%Reflect.construct%` writes its algorithm twice), so this change answers both.

- **IsConstructor** of any value: `whereConstructor` of the innermost target (`proxyBase`), for `Reflect.construct`'s two
  operands and for the sites below. `proxyConstruct` has it as a private helper today.
- **The prototype of a newTarget** is read through a proxy's `get` trap in one place, for a source function and a built-in.
- **Sites that call it where their constructor may be a proxy:** TypedArraySpeciesCreate and TypedArrayCreate,
  ArraySpeciesCreate, `Array.from` and `of`, `ArrayBuffer.prototype.slice`, NewPromiseCapability, RegExp's `split`, a class's
  heritage. Where it cannot be one they keep their form, so a program without `Proxy` keeps its bytes.
- **What goes away:** `forwardedConstruct` and its abort "a forwarded proxy with a built-in constructor"; the second copy of
  the algorithm in `Reflect.construct`.

**Order.** It needs 8593 (PR 8578), 8602 (PR 8584) and 8585 (PR 8571) on main. The first two are merged here, with their
conflicts resolved; the code starts when the third has landed (its issue file is not on this branch, so `depends_on` gets it then).

**Left out.** `new.target` seen through a forwarded proxy (its own abort), `instanceof` (issue 8589), a bound proxy.

### Acceptance criteria

- Every row of the table and Session G's programs agree with node, traps and their order included.
- No test262 file is lost among those that create a proxy and among the species files.
- A program without `Proxy` has the same bytes.
- One IsConstructor and one Construct for any value; no site writes a proxy's [[Construct]] by itself; no import cycle.
