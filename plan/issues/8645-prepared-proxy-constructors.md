---
id: 8645
title: "A proxy of a constructor is a constructor wherever a built-in constructs, on the Prepared path"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [8039, 8589, 8593, 8602]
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

One answer for each of the three questions, for any value, in `src/ir/program/dynamic-proxy-invocation.ts`, over the function
forms that stay in `dynamic-function-operations.ts`:

- **IsConstructor.** `whereConstructs(b, instr, value, then, otherwise)`: `whereConstructor` of the value, of a proxy its
  innermost target (`proxyBase`). `proxyConstruct` has this as a private helper today; it becomes the shared one.
- **Construct.** `constructAny(b, instr, callee, args, otherwise)`: `constructOr` of a function, `proxyConstruct` of a proxy.
- **The prototype of a newTarget.** The read of `prototype` goes through a proxy's `get` trap, as `forwardedConstruct` does
  today; the function form takes it as an operand, for a source function and for a built-in (issue 8593) alike.

The sites that ask: TypedArraySpeciesCreate and TypedArrayCreate, ArraySpeciesCreate, `Array.from` and `of`,
`ArrayBuffer.prototype.slice`, NewPromiseCapability, RegExp's `split`, a class's heritage, `Reflect.construct`'s newTarget. A
program without `Proxy` keeps its bytes: each form splits only where the value may be a proxy.

**A built-in behind a proxy** (`new (new Proxy(Uint8Array, {}))(2)`) is the abort "a forwarded proxy with a built-in
constructor". Issue 8593 brought the construction of a built-in for another newTarget; the forwarded construction uses it.

**What goes away.** The private IsConstructor walk of `proxyConstruct`, the second read of a proxy's `prototype`, the abort above.

**Left out.** `new.target` seen through a forwarded proxy (its own abort), `instanceof` (issue 8589), a bound proxy.

### Acceptance criteria

- Every row of the table and Session G's programs agree with node, traps and their order included.
- No test262 file is lost among those that create a proxy and among the species files.
- A program without `Proxy` has the same bytes.
- One IsConstructor and one Construct for any value; no site splits on a proxy by itself.
