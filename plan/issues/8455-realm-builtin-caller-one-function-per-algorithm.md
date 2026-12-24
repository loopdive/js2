---
id: 8455
title: "The realm's built-in caller copies every algorithm into one function: slow builds, and V8's locals limit"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 7777, 8341, 8374, 8509, 8523, 8553]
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

Measured 2026-12-22, 18:32 to 18:56Z: main 6609241946 against d5a3e3dd3b, target `standalone`, Prepared path required, each
compile and start in a fresh process, in turn. The machine was shared; its load was 8 to 18.

| Program | main | #8455 |
|---|---|---|
| `Object/defineProperty/15.2.3.6-4-100.js`, compile CPU, 3 runs | 8.8 / 8.1 / 7.9 s | 8.9 / 8.4 / 8.4 s |
| the same, bytes | 299,055 | 299,697 |
| the same, start CPU, peak memory | 32 to 39 ms, 67 MB | 30 to 34 ms, 67 MB |
| 128 built-ins held, compile CPU, 2 runs | 66.7 / 75.0 s | 55.7 / 54.9 s |
| the same, bytes | 1,750,086 | 1,710,294 |
| the same, the built-in caller | 758,344 bytes, the largest function | under 40,000 bytes |

- This one test262 file took 0.1 to 0.6 s more in each of the three pairs. That does not hold on average: 0.04 s per file over
  750 files (below). #8523 brings the gain for these files.
- The largest shared function is `%Reflect.construct%` with 247,398 bytes: it writes out `new` for every constructor (#8553).
- Loops through a value (median of 21, 100,000 calls): `Array.isArray` 31.5 to 26.0 ms, `Math.max` 17.9 to 16.8 ms,
  `slice.call` 42.8 to 37.0 ms, `indexOf.call` 151.8 to 123.3 ms. A source function: fastest run 3.30 to 3.33 ms before,
  3.27 to 3.36 ms after, in four rounds.
- Byte-identical: typed code for `standalone` and for the JS host, untyped code for the JS host and in the ordinary
  pipeline, a Prepared program without a built-in as a value.
- V8 ran out of memory on both versions of the program with 128 built-ins, because its own top level has 420 KB. So a second
  program reads each of the 128 built-ins in a small function and calls one through a value (measured 20:40 to 20:47Z):

| 128 built-ins, each read in its own function | main | #8455 |
|---|---|---|
| start, 3 runs | stopped at 3 GB of memory each time | 0.26 to 0.60 s |
| start, peak memory | over 3 GB | 197 MB |
| compile CPU, peak memory (1 run) | 78.9 s, 2,109 MB | 64.1 s, 1,702 MB |
| bytes | 2,092,781 | 2,043,717 |
| largest function | the caller, 766,983 bytes | `%Reflect.construct%`, 247,736 bytes |

test262 on the Prepared path, target `standalone`, run by another session on 2026-12-22, base 059edb3e54 against 53207c2de5,
one run per side: 750 files from Array, String, Object, TypedArray, Date, Proxy, Function, Promise, Reflect and JSON, a list
fixed before the run.

| | main | #8455 |
|---|---|---|
| pass | 575 | 575, the same files |
| CPU of the whole run | 3,777 s | 3,807 s (0.04 s per file, noise with one run per side) |
| bytes of the 708 programs that compile | 100 % | 100.3 % |

Of the 175 files that fail on both sides, three name another function in the trap: the shared function stops now.
