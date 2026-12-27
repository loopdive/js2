---
id: 10080
title: "Programs can catch a recursion that goes too deep"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
related: [9786, 9812, 9414, 9059]
---

# Programs can catch a recursion that goes too deep

`function f() { f(); } try { f(); } catch (e) { … }` ended the whole program: V8 throws its own RangeError out of the
WebAssembly code, and no handler of the program gets it, not even `catch_all`. `staging/sm/extensions/recursion.js` needs
it, and so does every program that guards a recursion over data it does not trust.

## Implementation Plan

The program counts how deep it is and throws the realm's RangeError before the engine does.

**Where.** On the finished neutral Wasm code, as the last step in front of both backends, once the locals share their
slots: the size of a frame depends on them. Measured first: counting in the
IR made Acorn 2.6 times slower, because later passes (`receiver-arguments.ts` among them) know functions by the exact
shape of their code.

**What it may cost.** Nothing for a program that cannot need it: its bytes stay. Elsewhere only

- while a `try` runs: the level is 0 outside of every `try`, and there an overflow ends the program either way;
- where a recursion has to pass: a call that does not name its function, and one function per cycle of named calls.

**Structure.**

| Module | Its one question |
| --- | --- |
| `src/shared/contracts/guarded-cycles.ts` | which nodes of a call graph can run again below a guard (asked by both levels) |
| `src/ir/analysis/guarded-recursion.ts` | does the IR program have such a function under a `try`, else nothing is added |
| `src/ir/program/stack-overflow.ts` | the function that throws the RangeError, a derived unit |
| `src/wasm/physical/call-targets.ts` | what the calls of a Wasm program run |
| `src/wasm/physical/frame-size.ts` | how many bytes of stack a call of a function takes, about |
| `src/wasm/physical/counting-places.ts` | which calls and functions count, and how many bytes |
| `src/wasm/physical/count-stack-depth.ts` | rewrites the code |

**Reused and removed.** `strongComponents`; `closureRunsOf` moves out of `program-effects.ts` to `closure-runs.ts`, as two
analyses ask it now; `stackEffect` moves out of `operand-start.ts` to `src/wasm/physical/stack-effect.ts`;
`runtimeSupportUnit` replaces the unit that `program-source.ts` put together by hand in two places.

`new RegExp`'s own parser took every exception for "this pattern does not compile"; it now passes on one without a reason
of its own.

**Quality.** No budget grant, no exception in the module inventory, no pass over the program that a program without such a
recursion pays for beyond the one question.

**Correctness.** Node's answers on both backends, for recursion through functions, constructors, accessors, conversions,
proxies, callbacks, iterators and generators; the level is right again behind every way out of a `try`.

## Result

- `staging/sm/extensions/recursion.js` passes. Of 813 test262 files around recursion, `try`, proxies, sorting, promises,
  generators, RegExp and staging, 808 pass; the other 5 fail on main too.
- 804 of the 805 programs of `prepared-byte-identity.mts` keep their bytes (base 8fb0c814cf). The other one gains the
  function that throws, but no counting: only the runtime's own code has a recursion in a `try` there.
- `benchmarks/speed-guard/run.mjs --base HEAD`, 2026-12-27, container with 4 cores:

| Program | Time | Bytes |
| --- | --- | --- |
| acorn-wasmgc | 1.02 | +1.5 % |
| acorn-linear | 1.04 | +1.0 % |
| crypto | 0.99 | +1.4 % |
| richards | 1.00 | +1.1 % |
| deltablue | 0.97 | +1.1 % |
| raytrace | 1.01 | +1.1 % |
| navier-stokes | 1.00 | +1.2 % |
| splay | 1.03 | +1.2 % |

- 50 endless recursions, each on both backends, with V8's first compiler, its second one and both: all are caught but one
  (a function with 300 variables, on linear memory).

### Tried

- Counting in every function of a cycle, or in enough of them that no way between two is long: more exact, and 4 to 14 %
  slower on Acorn.
- One flat number of bytes per call that does not name its function: cuts recursions that end, by way of `reduce` or a
  proxy, at 180 rounds, and misses long chains of named calls.

### Limits

- The size of a frame is an estimate, fitted to V8 with its usual 984 KB. A function that keeps hundreds of variables can
  still reach the engine's end first; then all is as before.
- Below a `try`, a recursion ends at about 40 to 80 % of what the engine has room for, and at 20 to 30 % by way of a proxy
  or of `map.call`: 450 rounds there, 8,900 for a plain function.
- Outside of every `try` an overflow still ends the program with the engine's error.
- An endless recursion by tail calls in strict code runs forever, as before: it needs no stack.
- A program on a separately compiled library (#8635) does not count: its code calls functions that are not in it.
