---
id: 8455
title: "The realm's built-in caller copies every algorithm into one function: slow builds, and V8's locals limit"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 7777, 8341, 8374, 8509]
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

In the image of #8374 the caller had 110,185 instructions and 12,999 locals. V8 took 5.3 s and 3.9 GB to compile it at
start.

## Implementation Plan

One shared function per built-in, named `__realm_builtin:<id>`, with the caller's operands `(callee, receiver, args)`. The
caller keeps the identity tests and calls it. The first step of #8509.

| Module | Change |
|---|---|
| `src/ir/objects/to-primitive-helpers.ts` | renamed to `shared-functions.ts`: the lift of #7777 serves conversions and built-ins |
| `src/ir/program/dynamic-realm-calls.ts` | the helper symbol of a built-in's function (`builtinFunctionHelper`) |
| `src/ir/program/dynamic-builtin-call.ts` | `dynamicBuiltinFunction` writes one algorithm; the ladder's arm is a call |
| `src/ir/program/dynamic-value-legalization.ts` | legalizes the new helper symbol |

- A function belongs to a rung of `heldBuiltinRungs`, so there is no second list of built-ins. Its name is the id of the
  built-in. A rung whose built-ins vary with the program (the wrappers' `valueOf` and `toString`, the native getters) has a
  key of its own, because an image (#8374) finds the function by that name.
- The owner is the entry's initializer, else the program's first unit. Every module's initializer makes the caller, also
  where the entry only re-exports.
- Function.prototype's `call`, `apply` and `bind` stay in the caller, because they pass its argument vector on.
  `String.fromCharCode` stays as well: its loop over the arguments is the caller's own.
- A method call that knows its built-in still writes the algorithm at its site. #8509 decides about those.
- An abort inside a shared function has one site id for all callers. The text stays.

Acceptance: the same verdicts on the tests of the built-ins concerned; typed output and the JS host byte-identical; a loop
that calls a built-in through a value at most 5 % slower; one lifting mechanism.

## Result

To be filled in: compile CPU, bytes, start and peak memory before and after, the loops, the byte comparison, and the test262
sample.
