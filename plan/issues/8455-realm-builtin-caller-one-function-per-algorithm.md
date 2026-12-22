---
id: 8455
title: "The realm's built-in caller copies every algorithm into one function: slow builds, and V8's locals limit"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 7777, 8341, 8374]
---

# One function per built-in algorithm behind the realm's built-in caller

`__realm_builtin_caller` (`src/ir/program/dynamic-builtin-call.ts`) answers a call through a value that is a built-in,
for example `var f = Array.from; f(x)`. Its body is one ladder of identity tests, and each arm holds the full algorithm
inline. A program that reads several built-ins as values pays for every one of them, in one function.

## Measured

2026-12-22, main 999d893268 with PRs 8398 and 8430 merged in, target `standalone`, Prepared path required, CPU time of one
compile on a shared machine.

Forced, one-line program, every object family held, only the named methods held as values:

| Held as values | CPU | Bytes |
|---|---:|---:|
| nothing | 3.7 s | 199,440 |
| `from` (`Array` and `%TypedArray%`) | 24.6 s | 661,542 |
| `of` | 5.7 s | 266,013 |
| six Reflect methods (`construct`, `deleteProperty`, `get`, `has`, `ownKeys`, `setPrototypeOf`) | 39.7 s | 1,140,462 |
| nine names, mostly Promise statics (`then` to `keyFor`) | 38.0 s | 860,327 |
| all 191 | 222 s, 3.2 GB | 2,759,018 |

The last module does not load: `Compiling function "__realm_builtin_caller" failed: local count too large`. V8 allows
50,000 locals in a function.

Ordinary source, nothing forced:

```js
function f(x) { return x; }
var held = [new Proxy({}, {}), new Map(), new Set(), Symbol("s"), BigInt(1), new Date(0), /a/, new Uint8Array(1),
  new DataView(new ArrayBuffer(8)), new String("s"), new Number(1), new Boolean(true), new Error("e")];
var fns = [Array.from, Uint8Array.from, Reflect.construct, Reflect.deleteProperty, Reflect.get, Reflect.has,
  Reflect.ownKeys, Reflect.setPrototypeOf, Reflect.apply, Reflect.defineProperty, Reflect.set, Promise.all,
  Promise.allSettled, Promise.any, Promise.race, Promise.reject, Promise.resolve, f];
if (fns[fns.length - 1](5) !== 5) throw 1;
```

31 s CPU, 1.8 GB, 868,539 bytes. It loads and runs. `__realm_builtin_caller` has 15,381 locals and 179,838 of the
322,866 lines of the text form. The cost grows with the kinds a value of the program may have: the same functions without
the `held` line take 9 s and 336,630 bytes.

The same program with 127 built-ins in `fns` takes 68 s CPU, 2.0 GB and gives 1,732,050 bytes; it still loads. The locals
limit was reached with the forced set only: no ordinary program that reaches it has been found.

## Implementation Plan

To be confirmed by the implementer before code.

1. Emit one function per rung of `heldBuiltinRungs`, with the caller's signature `(callee, this, arguments)`. The ladder
   keeps the identity tests and calls it. `src/ir/objects/to-primitive-helpers.ts` (#7777) already lifts one function per
   variant for ToPrimitive: use the same mechanism, not a second one.
2. Where a call site knows the built-in and inlines the algorithm today, measure calling the lifted function instead.
   That is a second step with its own numbers, because it can cost run time.

Expected effect, not measured: the locals limit no longer applies to the sum. Build time falls where it grows faster than
linearly in the size of one function; the amount of lowered code stays the same until step 2.

Correctness: the same verdicts on the tests of the built-ins concerned, and `tests/issue-7557*` unchanged. Quality: one
lifting mechanism, no second list of built-ins.
